import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

const translateWithAI = vi.hoisted(() => vi.fn());
vi.mock('~/utils/aiTranslation', () => ({ translateWithAI }));

import translateRouter from '~/controllers/translate';
import prisma from '~/prisma';
import { makeApp } from './helpers/app';
import { createApiKey, createFrenchRow, findRow, asV2Row, auth } from './helpers/factories';

/**
 * THE v2 BACKWARDS-COMPATIBILITY GATE.
 *
 * Every value here is a hard-coded literal, deliberately NOT imported from
 * i18n-keyless-core. These are the exact bytes an i18n-keyless v2 SDK puts on the wire,
 * and they must keep working after the backend is upgraded to core v3 — where `cn` becomes
 * `zh-Hans` and `cz` becomes `cs`, while the other 17 codes are unchanged.
 *
 * Importing AVAILABLE_LANGS here would defeat the whole point: the constant would shift
 * under the assertions during the upgrade and the file would keep passing while real v2
 * clients broke.
 *
 * If this file goes red after the core bump, v2 clients in production are broken. It is
 * not a test to "fix" — it is the thing being protected.
 */

/** The 19 language codes i18n-keyless v2 shipped, spelled as v2 spells them. */
const V2_LANGS = [
  'fr',
  'en',
  'nl',
  'it',
  'de',
  'es',
  'pl',
  'pt',
  'ro',
  'hu',
  'sv',
  'tr',
  'ja',
  'cn',
  'cz',
  'ru',
  'ko',
  'ar',
  'el',
] as const;

/** The two that are renamed in v3; the rest travel identically. */
const V2_ONLY_LANGS = ['cn', 'cz'] as const;

const V2_VERSION_HEADER = { Version: '2.6.2' };

const app = () => makeApp('/translate', translateRouter);
const v2Post = (key: string, body: Record<string, unknown>) =>
  request(app()).post('/translate/').set(auth(key)).set(V2_VERSION_HEADER).send(body);
const v2Get = (key: string, path: string) => request(app()).get(path).set(auth(key)).set(V2_VERSION_HEADER);

beforeEach(() => {
  translateWithAI.mockReset();
  translateWithAI.mockImplementation(async ({ targetLanguages, key }) =>
    Object.fromEntries(targetLanguages.map((l: string) => [l, `${l.toUpperCase()}:${key}`])),
  );
});

describe('v2 wire contract: POST /translate', () => {
  it('accepts every one of the 19 v2 language codes', async () => {
    const key = await createApiKey();

    const res = await v2Post(key.key, {
      key: 'Bonjour',
      languages: [...V2_LANGS],
      primaryLanguage: 'fr',
    });

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it.each(V2_ONLY_LANGS)('accepts %s, the code v3 renames', async (lang) => {
    const key = await createApiKey();

    const res = await v2Post(key.key, {
      key: 'Bonjour',
      languages: ['en', lang],
      primaryLanguage: 'fr',
    });

    expect(res.status).toBe(200);
    expect(res.body.data.translation[lang]).toBeTruthy();
  });

  it('stores what a v2 client sent under cn and cz, readable back', async () => {
    const key = await createApiKey();

    await v2Post(key.key, {
      key: 'Bonjour',
      languages: ['cn', 'cz'],
      primaryLanguage: 'fr',
      forceTemporary: { cn: '你好', cz: 'Ahoj' },
    });

    // read back through the very serializer a v2 client is answered with, so a broken
    // code mapping fails here instead of passing a hand-written one
    const row = asV2Row(await findRow({ api_key: key.key }));
    expect(row?.cn).toBe('你好');
    expect(row?.cz).toBe('Ahoj');
  });

  it('accepts a v2 originLanguage (UGC) of cn', async () => {
    const key = await createApiKey();
    translateWithAI.mockResolvedValueOnce({ fr: 'Bonjour le monde' });

    const res = await v2Post(key.key, {
      key: '你好世界',
      languages: ['en'],
      primaryLanguage: 'fr',
      originLanguage: 'cn',
    });

    expect(res.status).toBe(200);
    expect(res.body.data.translation.cn).toBe('你好世界');
    expect(res.body.data.translation.origin_language).toBe('cn');
  });

  it('does not put the v3-only Indonesian code in a v2 payload', async () => {
    const key = await createApiKey();

    const res = await v2Post(key.key, { key: 'Bonjour', languages: ['en'], primaryLanguage: 'fr' });

    expect(res.status).toBe(200);
    // to a v2 client `id` is the row's primary key, and nothing else
    expect(typeof res.body.data.translation.id).toBe('number');
    expect(res.body.data.translation.languages).not.toHaveProperty('id');
  });
});

describe('v2 wire contract: GET /translate/:lang', () => {
  it.each(V2_ONLY_LANGS)('serves the dictionary for %s', async (lang) => {
    const key = await createApiKey({ supported_languages: V2_LANGS.join(',') });
    await createFrenchRow(key.key, { fr: 'Bonjour', [lang]: 'TRANSLATED' });

    const res = await v2Get(key.key, `/translate/${lang}`);

    expect(res.status).toBe(200);
    expect(res.body.data.translations).toEqual({ Bonjour: 'TRANSLATED' });
  });

  it('serves every v2 language code without a 400', async () => {
    const key = await createApiKey({ supported_languages: V2_LANGS.join(',') });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    for (const lang of V2_LANGS) {
      const res = await v2Get(key.key, `/translate/${lang}`);
      expect(res.status, `GET /translate/${lang}`).toBe(200);
    }
  });
});

describe('v2 wire contract: GET /translate/ (node SDK, all languages)', () => {
  it('keys the payload with the v2 codes the client understands', async () => {
    const key = await createApiKey({ supported_languages: 'en,cn,cz' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello', cn: '你好', cz: 'Ahoj' });

    const res = await v2Get(key.key, '/translate/');

    expect(res.status).toBe(200);
    // A v2 node client drops any language code it does not recognise, so emitting
    // zh-Hans / cs to it would silently lose Chinese and Czech.
    expect(res.body.data.translations.cn).toEqual({ Bonjour: '你好' });
    expect(res.body.data.translations.cz).toEqual({ Bonjour: 'Ahoj' });
    expect(res.body.data.translations).not.toHaveProperty('zh-Hans');
    expect(res.body.data.translations).not.toHaveProperty('cs');
  });
});

describe('v2 wire contract: POST /translate/last-used-translations', () => {
  it('accepts the legacy flat payload with a v2 primary language', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await request(app())
      .post('/translate/last-used-translations')
      .set(auth(key.key))
      .set(V2_VERSION_HEADER)
      .send({ primaryLanguage: 'fr', translationsUsage: { Bonjour: '2026-08-04' } });

    expect(res.status).toBe(200);
    const row = await findRow({ api_key: key.key });
    expect(row?.last_used_at).toBe('2026-08-04');
  });
});
