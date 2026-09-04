import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

const translateWithAI = vi.hoisted(() => vi.fn());
vi.mock('~/utils/aiTranslation', () => ({ translateWithAI }));

import translateRouter from '~/controllers/translate';
import prisma from '~/prisma';
import { makeApp } from './helpers/app';
import { createApiKey, auth } from './helpers/factories';
import { sourceHash } from '~/utils/translation-row';

const app = () => makeApp('/translate', translateRouter);
const post = (key: string, body: Record<string, unknown>) =>
  request(app()).post('/translate/').set(auth(key)).send(body);

/**
 * Holds every caller until `n` of them have arrived, then releases them together.
 *
 * Racing requests with plain `Promise.all` is not a test: whether the interleaving that
 * exposes the bug actually happens is down to timing, so it passes on a fast machine and
 * fails in CI (a probe run had 8 concurrent requests serialise cleanly, 8x200 and one
 * row). Gating a specific call makes the interleaving deterministic.
 */
function barrier(n: number) {
  let arrived = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  return async () => {
    arrived += 1;
    if (arrived >= n) release();
    await gate;
  };
}

beforeEach(() => {
  translateWithAI.mockReset();
  translateWithAI.mockImplementation(async ({ targetLanguages, key }) =>
    Object.fromEntries(targetLanguages.map((l: string) => [l, `${l.toUpperCase()}:${key}`])),
  );
});

describe('POST /translate — concurrent first write of the same key', () => {
  /**
   * The handler is check-then-act: `findFirst` by source text, and on a miss `create`.
   * Blocking every `create` until all N have arrived guarantees all N passed `findFirst`
   * while the row still did not exist — the exact interleaving two SDK clients hit when a
   * screen renders the same new string on two devices at once.
   */
  async function racedCreates(n: number, key: string) {
    const gate = barrier(n);
    const create = prisma.translations.create.bind(prisma.translations);
    // cast: prisma's create returns a fluent client, not a bare promise, and the mock
    // only needs to be awaitable
    const spy = vi
      .spyOn(prisma.translations, 'create')
      .mockImplementation(((args: Parameters<typeof create>[0]) => gate().then(() => create(args))) as never);

    const results = await Promise.all(
      Array.from({ length: n }, () =>
        post(key, { key: 'Bonjour', languages: ['en'], primaryLanguage: 'fr' }),
      ),
    );
    spy.mockRestore();
    return results;
  }

  it('serves every racer, and still writes exactly one row', async () => {
    const key = await createApiKey();

    const results = await racedCreates(4, key.key);

    // the unique index still does its job
    const rows = await prisma.translations.findMany({ where: { api_key: key.key } });
    expect(rows).toHaveLength(1);

    // ...and the losers now recover by re-reading the winner's row instead of 500ing
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
  });

  it('gives every racer the same row, with the translation filled in', async () => {
    const key = await createApiKey();

    const results = await racedCreates(4, key.key);

    const ids = results.map((r) => r.body.data.translation.id);
    expect(new Set(ids).size).toBe(1);
    for (const res of results) {
      expect(res.body.data.translation.fr).toBe('Bonjour');
      expect(res.body.data.translation.en).toBe('EN:Bonjour');
    }
  });

  // Same table now, but a different source language: the unique index is
  // (api_key, source_lang, source_hash, context, namespace), so the race is per source language.
  it('recovers a losing racer on an English-primary project too', async () => {
    const key = await createApiKey({ primary_language: 'en', supported_languages: 'fr' });
    const gate = barrier(3);
    const create = prisma.translations.create.bind(prisma.translations);
    const spy = vi
      .spyOn(prisma.translations, 'create')
      .mockImplementation(((args: Parameters<typeof create>[0]) => gate().then(() => create(args))) as never);

    const results = await Promise.all(
      Array.from({ length: 3 }, () =>
        post(key.key, { key: 'Hello', languages: ['fr'], primaryLanguage: 'en' }),
      ),
    );
    spy.mockRestore();

    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await prisma.translations.count({ where: { api_key: key.key } })).toBe(1);
  });

  it('does NOT swallow a failure that is not a unique-constraint violation', async () => {
    const key = await createApiKey();
    const spy = vi.spyOn(prisma.translations, 'create').mockRejectedValueOnce(new Error('disk on fire'));

    const res = await post(key.key, { key: 'Bonjour', languages: ['en'], primaryLanguage: 'fr' });
    spy.mockRestore();

    expect(res.status).toBe(500);
  });

  it('rethrows a unique violation when the re-read finds nothing', async () => {
    // A P2002 on some OTHER constraint would leave the re-read empty; that is not a race
    // we can recover from, so it must surface rather than silently return a wrong row.
    const key = await createApiKey();
    const conflict = Object.assign(new Error('unique failed'), { code: 'P2002' });
    const createSpy = vi.spyOn(prisma.translations, 'create').mockRejectedValueOnce(conflict);
    const readSpy = vi
      .spyOn(prisma.translations, 'findFirst')
      .mockResolvedValueOnce(null) // the handler's own lookup
      .mockResolvedValueOnce(null) // the donor lookup
      .mockResolvedValueOnce(null); // the recovery re-read

    const res = await post(key.key, { key: 'Bonjour', languages: ['en'], primaryLanguage: 'fr' });
    createSpy.mockRestore();
    readSpy.mockRestore();

    expect(res.status).toBe(500);
  });

  it('does not corrupt the row the winner wrote', async () => {
    const key = await createApiKey();

    await racedCreates(3, key.key);

    const row = await prisma.translations.findFirst({ where: { api_key: key.key } });
    expect(row?.source_text).toBe('Bonjour');
    expect(row?.t_en).toBe('EN:Bonjour');
  });

  it('serves every request once the row exists — the race is first-write only', async () => {
    const key = await createApiKey();
    await post(key.key, { key: 'Bonjour', languages: ['en'], primaryLanguage: 'fr' });

    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        post(key.key, { key: 'Bonjour', languages: ['en'], primaryLanguage: 'fr' }),
      ),
    );

    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await prisma.translations.count({ where: { api_key: key.key } })).toBe(1);
  });

  it('lets concurrent writes of DIFFERENT keys all succeed', async () => {
    const key = await createApiKey();

    const results = await Promise.all(
      ['Bonjour', 'Au revoir', 'Merci', 'Bonsoir'].map((text) =>
        post(key.key, { key: text, languages: ['en'], primaryLanguage: 'fr' }),
      ),
    );

    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await prisma.translations.count({ where: { api_key: key.key } })).toBe(4);
  });

  it('keeps the same source text in two namespaces apart under concurrency', async () => {
    const key = await createApiKey();

    const results = await Promise.all(
      ['default', 'checkout', 'onboarding'].map((namespace) =>
        post(key.key, { key: 'Payer', namespace, languages: ['en'], primaryLanguage: 'fr' }),
      ),
    );

    expect(results.every((r) => r.status === 200)).toBe(true);
    const rows = await prisma.translations.findMany({ where: { api_key: key.key } });
    expect(rows.map((r) => r.namespace).sort()).toEqual(['checkout', 'default', 'onboarding']);
  });

  /**
   * These pin the guard itself, not just its happy path.
   *
   * The two tests above ("not a unique violation", "re-read finds nothing") both end in a
   * 500, so they cannot tell the two reasons apart: widening the P2002 check to accept any
   * error passes them both. Mutation testing found exactly that — `true && …code ===
   * 'P2002'` survived. The distinguishing case is an error that is NOT a unique violation
   * while a row the re-read WOULD return exists: correct code rethrows, a loosened guard
   * silently returns someone else's row.
   */
  async function failCreateWith(thrown: unknown, key: string) {
    const decoy = await prisma.translations.create({
      data: {
        api_key: key,
        source_lang: 'fr',
        source_text: 'Bonjour',
        source_hash: sourceHash('Bonjour'),
        context: '',
        namespace: 'default',
        t_fr: 'Bonjour',
        t_en: 'DECOY',
      },
    });
    const createSpy = vi.spyOn(prisma.translations, 'create').mockRejectedValueOnce(thrown as Error);
    const findSpy = vi
      .spyOn(prisma.translations, 'findFirst')
      .mockResolvedValueOnce(null) // the handler's own lookup: forces the create path
      .mockResolvedValueOnce(null) // the donor lookup
      .mockResolvedValueOnce(decoy); // the recovery re-read WOULD succeed
    const res = await post(key, { key: 'Bonjour', languages: ['en'], primaryLanguage: 'fr' });
    createSpy.mockRestore();
    findSpy.mockRestore();
    return res;
  }

  it('rethrows a non-P2002 error even when the re-read would have found a row', async () => {
    const key = await createApiKey();
    const res = await failCreateWith(new Error('disk on fire'), key.key);
    expect(res.status).toBe(500);
  });

  it('rethrows a P2001 — only P2002 is a unique violation', async () => {
    const key = await createApiKey();
    const res = await failCreateWith(Object.assign(new Error('nope'), { code: 'P2001' }), key.key);
    expect(res.status).toBe(500);
  });

  it('rethrows a thrown value that is not an object at all', async () => {
    const key = await createApiKey();
    const res = await failCreateWith('a bare string', key.key);
    expect(res.status).toBe(500);
  });

  // A thrown null is still rethrown rather than swallowed — but it does not become a 500.
  // `catchErrors` forwards with `.catch(next)`, and `next(null)` means "no error" to
  // express, so the request falls through the stack and ends as a 404. Prisma never throws
  // a falsy value, so this is an edge of `catchErrors`, not of the retry. What matters
  // here is that the row was NOT silently returned as a success.
  it('does not swallow a thrown null (falls through to 404, never 200)', async () => {
    const key = await createApiKey();
    const res = await failCreateWith(null, key.key);
    expect(res.status).toBe(404);
    expect(res.status).not.toBe(200);
  });
});
