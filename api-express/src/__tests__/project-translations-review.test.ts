/**
 * Human review of translations, from the dashboard.
 *
 * `reviewed_languages` is a comma-separated list of the languages a person checked on one
 * row. Three writers touch it: the review route (a checkbox, or "approve the row"), the
 * override route (a value a person typed counts as reviewed), and `POST /translate` (a
 * cell the AI rewrites loses its mark). The list travels in the caller's dialect, like
 * `origin_language`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

const translateWithAI = vi.hoisted(() => vi.fn());
vi.mock('~/utils/aiTranslation', () => ({ translateWithAI }));

import projectRouter from '~/controllers/project';
import translateRouter from '~/controllers/translate';
import prisma from '~/prisma';
import { withReviewed } from '~/utils/translation-row';
import { makeApp } from './helpers/app';
import { createApiKey, createFrenchRow, createUser, linkUserToProject, auth } from './helpers/factories';
import { jwtCookie } from './helpers/jwt';

const app = () => makeApp('/project', projectRouter, { passport: true });
const today = () => new Date().toISOString().slice(0, 10);

async function projectFor(overrides: Parameters<typeof createApiKey>[0] = {}) {
  const key = await createApiKey(overrides);
  const user = await createUser();
  await linkUserToProject(user.email, key.key);
  return { key, user };
}

const asUser = (req: request.Test, apiKey: string, email: string) =>
  req.set(auth(apiKey)).set('Cookie', jwtCookie(email));

const review = (
  id: number,
  apiKey: string,
  email: string,
  body: Record<string, unknown>,
  version?: string,
) => {
  const req = asUser(request(app()).put(`/project/translations/${id}/review`), apiKey, email);
  return (version ? req.set({ Version: version }) : req).send(body);
};

beforeEach(() => {
  translateWithAI.mockReset();
  translateWithAI.mockImplementation(async ({ targetLanguages, key }) =>
    Object.fromEntries(targetLanguages.map((l: string) => [l, `${l.toUpperCase()}:${key}`])),
  );
});

describe('withReviewed', () => {
  it('adds, keeps order, never duplicates, and removes', () => {
    expect(withReviewed('', ['en'], true)).toBe('en');
    expect(withReviewed('en', ['es', 'en'], true)).toBe('en,es');
    expect(withReviewed('en,es,de', ['es'], false)).toBe('en,de');
    expect(withReviewed(null, ['es'], false)).toBe('');
  });
});

describe('PUT /project/translations/:id/review', () => {
  it('marks one language, then all, then takes one back — and answers the row', async () => {
    const { key, user } = await projectFor({ supported_languages: 'en,es' });
    const row = await createFrenchRow(key.key, {
      fr: 'Bonjour',
      en: 'Hello',
      es: 'Hola',
      last_used_at: today(),
    });

    const one = await review(row.id, key.key, user.email, { languages: ['en'], reviewed: true });
    expect(one.status).toBe(200);
    expect(one.body.data.translation.reviewed_languages).toBe('en');

    const all = await review(row.id, key.key, user.email, { languages: ['en', 'es'], reviewed: true });
    expect(all.body.data.translation.reviewed_languages).toBe('en,es');

    const back = await review(row.id, key.key, user.email, { languages: ['en'], reviewed: false });
    expect(back.body.data.translation.reviewed_languages).toBe('es');
    expect((await prisma.translations.findUnique({ where: { id: row.id } }))?.reviewed_languages).toBe('es');
  });

  it('stores v3 codes and answers each client in its own dialect', async () => {
    const { key, user } = await projectFor({ supported_languages: 'zh-Hans' });
    const row = await createFrenchRow(key.key, { fr: 'Bonjour', cn: '你好', last_used_at: today() });

    const v2 = await review(row.id, key.key, user.email, { languages: ['cn'], reviewed: true });
    expect(v2.body.data.translation.reviewed_languages).toBe('cn');
    expect((await prisma.translations.findUnique({ where: { id: row.id } }))?.reviewed_languages).toBe(
      'zh-Hans',
    );

    const v3 = await review(row.id, key.key, user.email, { languages: ['zh-Hans'], reviewed: true }, '3.0.0');
    expect(v3.body.data.translation.reviewed_languages).toBe('zh-Hans');
  });

  it('does not bump the refresh cursor: a review changes nothing a client renders', async () => {
    const { key, user } = await projectFor();
    const row = await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });
    const before = (await prisma.translationsApiKeys.findUnique({ where: { key: key.key } }))!
      .last_translation_updated_at;

    await review(row.id, key.key, user.email, { languages: ['en'], reviewed: true });

    const after = (await prisma.translationsApiKeys.findUnique({ where: { key: key.key } }))!
      .last_translation_updated_at;
    expect(after).toBe(before);
  });

  it('400s on an empty list, an unknown code, or a missing flag', async () => {
    const { key, user } = await projectFor();
    const row = await createFrenchRow(key.key, { fr: 'Bonjour' });
    for (const body of [
      { languages: [], reviewed: true },
      { languages: ['klingon'], reviewed: true },
      { languages: ['en'] },
    ]) {
      const res = await review(row.id, key.key, user.email, body);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Invalid request body');
    }
  });

  it('400s when the user is not a member, 404s on a row of another project', async () => {
    const { key, user } = await projectFor();
    const stranger = await createUser();
    const other = await createApiKey();
    const mine = await createFrenchRow(key.key, { fr: 'Mine' });
    const theirs = await createFrenchRow(other.key, { fr: 'Theirs' });

    const notMember = await review(mine.id, key.key, stranger.email, { languages: ['en'], reviewed: true });
    expect(notMember.status).toBe(400);
    expect(notMember.body.error).toBe('Project not found');

    const wrongProject = await review(theirs.id, key.key, user.email, { languages: ['en'], reviewed: true });
    expect(wrongProject.status).toBe(404);
    expect((await prisma.translations.findUnique({ where: { id: theirs.id } }))?.reviewed_languages).toBe('');
  });
});

describe('reviewed_languages on the other routes', () => {
  it('GET /project/translations lists it, in the dialect of the caller', async () => {
    const { key, user } = await projectFor({ supported_languages: 'zh-Hans,en' });
    await createFrenchRow(key.key, { fr: 'Bonjour', cn: '你好', en: 'Hello', last_used_at: today() });
    const row = await prisma.translations.findFirstOrThrow({ where: { api_key: key.key } });
    await prisma.translations.update({ where: { id: row.id }, data: { reviewed_languages: 'zh-Hans,en' } });

    const v2 = await asUser(request(app()).get('/project/translations'), key.key, user.email);
    expect(v2.body.data.translations[0].reviewed_languages).toBe('cn,en');
    const v3 = await asUser(
      request(app()).get('/project/translations').set({ Version: '3.0.0' }),
      key.key,
      user.email,
    );
    expect(v3.body.data.translations[0].reviewed_languages).toBe('zh-Hans,en');
  });

  it('an override from the dashboard marks that language reviewed', async () => {
    const { key, user } = await projectFor();
    const row = await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello', es: 'Hola' });

    await asUser(request(app()).put(`/project/translations/${row.id}`), key.key, user.email).send({
      language: 'en',
      value: 'Hello there',
    });

    const after = await prisma.translations.findUnique({ where: { id: row.id } });
    expect(after?.t_en).toBe('Hello there');
    expect(after?.reviewed_languages).toBe('en');
  });

  it('a cell the AI rewrites loses its mark; the others keep theirs', async () => {
    const key = await createApiKey({ supported_languages: 'en,es' });
    const row = await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello', es: null });
    await prisma.translations.update({ where: { id: row.id }, data: { reviewed_languages: 'en,es' } });

    const res = await request(makeApp('/translate', translateRouter))
      .post('/translate/')
      .set(auth(key.key))
      .send({ key: 'Bonjour', primaryLanguage: 'fr', languages: ['en', 'es'] });

    expect(res.status).toBe(200);
    expect(translateWithAI).toHaveBeenCalledTimes(1);
    expect(translateWithAI.mock.calls[0][0].targetLanguages).toEqual(['es']);
    const after = await prisma.translations.findUnique({ where: { id: row.id } });
    expect(after?.t_es).toBe('ES:Bonjour');
    expect(after?.reviewed_languages).toBe('en');
    expect(res.body.data.translation.reviewed_languages).toBe('en');
  });
});
