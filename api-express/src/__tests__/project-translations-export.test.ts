import { describe, it, expect } from 'vitest';
import request from 'supertest';
import projectRouter from '~/controllers/project';
import { makeApp } from './helpers/app';
import {
  createApiKey,
  createFrenchRow,
  createRow,
  createUser,
  linkUserToProject,
  auth,
} from './helpers/factories';
import { jwtCookie } from './helpers/jwt';

const app = () => makeApp('/project', projectRouter, { passport: true });
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);

/** A project owned by a dashboard user, which is what the project routes require. */
async function projectFor(overrides: Parameters<typeof createApiKey>[0] = {}) {
  const key = await createApiKey(overrides);
  const user = await createUser();
  await linkUserToProject(user.email, key.key);
  return { key, user };
}

const asUser = (req: request.Test, apiKey: string, email: string) =>
  req.set(auth(apiKey)).set('Cookie', jwtCookie(email));

describe('GET /project/translations/export', () => {
  it('rejects a request with a valid bearer token but no user JWT', async () => {
    const key = await createApiKey();
    const res = await request(app()).get('/project/translations/export').set(auth(key.key));
    expect(res.status).toBe(401);
  });

  it('400s "Project not found" when the user is not linked to the project', async () => {
    const key = await createApiKey();
    const user = await createUser();

    const res = await asUser(request(app()).get('/project/translations/export'), key.key, user.email);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Project not found');
  });

  it('downloads a JSON file with the exported_at, primary_language, languages and rows', async () => {
    const { key, user } = await projectFor({
      app_name: 'My App',
      primary_language: 'fr',
      supported_languages: 'en,es',
    });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello', es: 'Hola', last_used_at: today() });

    const res = await asUser(request(app()).get('/project/translations/export'), key.key, user.email);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.headers['content-disposition']).toMatch(
      /^attachment; filename="my-app-translations-\d{4}-\d{2}-\d{2}\.json"$/,
    );
    expect(res.body.exported_at).toBeTruthy();
    expect(new Date(res.body.exported_at).toString()).not.toBe('Invalid Date');
    expect(res.body.primary_language).toBe('fr');
    expect(res.body.languages).toEqual(['en', 'es']);
    expect(res.body.translations).toHaveLength(1);
    expect(res.body.translations[0].fr).toBe('Bonjour');
    expect(res.body.translations[0].en).toBe('Hello');
    expect(res.body.translations[0].es).toBe('Hola');
    // The success payload is the file itself — no `ok`/`data` envelope.
    expect(res.body.ok).toBeUndefined();
    expect(res.body.data).toBeUndefined();
  });

  it('keys the exported rows and languages list in the caller dialect', async () => {
    const { key, user } = await projectFor({ supported_languages: 'zh-Hans,cs' });
    await createFrenchRow(key.key, { fr: 'Bonjour', cn: '你好', cz: 'Ahoj', last_used_at: today() });

    const v2 = await asUser(request(app()).get('/project/translations/export'), key.key, user.email);
    const v3 = await asUser(
      request(app()).get('/project/translations/export').set({ Version: '3.0.0' }),
      key.key,
      user.email,
    );

    expect(v2.body.languages).toEqual(['cn', 'cz']);
    expect(v3.body.languages).toEqual(['zh-Hans', 'cs']);
    expect(v2.body.translations[0].cn).toBe('你好');
    expect(v3.body.translations[0]['zh-Hans']).toBe('你好');
  });

  it('includes rows unused for more than 30 days, unlike GET /translations', async () => {
    // An export is a backup, or the way out: the 30-day window the table shows would
    // silently drop every key no page asked for this month.
    const { key, user } = await projectFor();
    await createFrenchRow(key.key, { fr: 'Recent', last_used_at: daysAgo(2) });
    await createFrenchRow(key.key, { fr: 'Stale', last_used_at: daysAgo(60) });

    const res = await asUser(request(app()).get('/project/translations/export'), key.key, user.email);

    expect(res.body.translations.map((t: { fr: string }) => t.fr)).toEqual(['Recent', 'Stale']);
  });

  it('never returns another project rows', async () => {
    const { key, user } = await projectFor();
    const other = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Mine', last_used_at: today() });
    await createFrenchRow(other.key, { fr: 'Theirs', last_used_at: today() });

    const res = await asUser(request(app()).get('/project/translations/export'), key.key, user.email);

    expect(res.body.translations.map((t: { fr: string }) => t.fr)).toEqual(['Mine']);
  });

  it('filters by namespace when asked', async () => {
    const { key, user } = await projectFor();
    await createFrenchRow(key.key, { fr: 'Depuis emails', namespace: 'emails', last_used_at: today() });
    await createFrenchRow(key.key, { fr: 'Depuis defaut', namespace: 'default', last_used_at: today() });

    const res = await asUser(
      request(app()).get('/project/translations/export').query({ namespace: 'emails' }),
      key.key,
      user.email,
    );

    expect(res.body.translations.map((t: { fr: string }) => t.fr)).toEqual(['Depuis emails']);
  });

  it('400s when the project primary language is not a language at all', async () => {
    const { key, user } = await projectFor({ primary_language: 'klingon' });

    const res = await asUser(request(app()).get('/project/translations/export'), key.key, user.email);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid primary language/);
  });

  it('serves an English-primary project from the English table', async () => {
    const { key, user } = await projectFor({ primary_language: 'en', supported_languages: 'fr' });
    await createRow(key.key, 'en', { en: 'Hello', fr: 'Bonjour', last_used_at: today() });

    const res = await asUser(request(app()).get('/project/translations/export'), key.key, user.email);

    expect(res.status).toBe(200);
    expect(res.body.primary_language).toBe('en');
    expect(res.body.translations[0].en).toBe('Hello');
  });
});
