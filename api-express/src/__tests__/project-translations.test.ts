import { describe, it, expect } from 'vitest';
import request from 'supertest';
import projectRouter from '~/controllers/project';
import prisma from '~/prisma';
import { makeApp } from './helpers/app';
import {
  createApiKey,
  createFrenchRow,
  createEnglishRow,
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

describe('GET /project/translations', () => {
  it('rejects a request with a valid bearer token but no user JWT', async () => {
    const key = await createApiKey();
    const res = await request(app()).get('/project/translations').set(auth(key.key));
    expect(res.status).toBe(401);
  });

  it('400s "Project not found" when the user is not linked to the project', async () => {
    const key = await createApiKey();
    const user = await createUser();

    const res = await asUser(request(app()).get('/project/translations'), key.key, user.email);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Project not found');
  });

  it('returns the rows plus the project metadata', async () => {
    const { key, user } = await projectFor({ supported_languages: 'en,es' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello', last_used_at: today() });

    const res = await asUser(request(app()).get('/project/translations'), key.key, user.email);

    expect(res.status).toBe(200);
    expect(res.body.data.primaryLanguage).toBe('fr');
    expect(res.body.data.supportedLanguages).toEqual(['en', 'es']);
    expect(res.body.data.translations).toHaveLength(1);
    expect(res.body.data.translations[0].fr).toBe('Bonjour');
  });

  /**
   * The dashboard reads `supportedLanguages` and then looks each code up as a key ON the
   * rows beside it. If the two halves of the payload spoke different dialects, it would
   * look for `zh-Hans` on a row keyed `cn` and render an empty column — no error anywhere.
   */
  it('keys the rows and lists supportedLanguages in the SAME dialect', async () => {
    const { key, user } = await projectFor({ supported_languages: 'zh-Hans,cs' });
    await createFrenchRow(key.key, { fr: 'Bonjour', cn: '你好', cz: 'Ahoj', last_used_at: today() });

    const v2 = await asUser(request(app()).get('/project/translations'), key.key, user.email);
    const v3 = await asUser(
      request(app()).get('/project/translations').set({ Version: '3.0.0' }),
      key.key,
      user.email,
    );

    expect(v2.body.data.supportedLanguages).toEqual(['cn', 'cz']);
    expect(v3.body.data.supportedLanguages).toEqual(['zh-Hans', 'cs']);
    for (const [res, codes] of [
      [v2, ['cn', 'cz']],
      [v3, ['zh-Hans', 'cs']],
    ] as const) {
      for (const code of codes) {
        expect(res.body.data.translations[0][code], `${code} on the row`).toBeTruthy();
      }
    }
  });

  it('reports the primary language in the caller dialect too', async () => {
    const { key, user } = await projectFor({ primary_language: 'zh-Hans', supported_languages: 'en' });
    await createRow(key.key, 'zh-Hans', { 'zh-Hans': '你好', en: 'Hello', last_used_at: today() });

    const v2 = await asUser(request(app()).get('/project/translations'), key.key, user.email);

    expect(v2.body.data.primaryLanguage).toBe('cn');
    expect(v2.body.data.translations[0].cn).toBe('你好');
  });

  it('hides rows unused for more than 30 days', async () => {
    const { key, user } = await projectFor();
    await createFrenchRow(key.key, { fr: 'Recent', last_used_at: daysAgo(2) });
    await createFrenchRow(key.key, { fr: 'Stale', last_used_at: daysAgo(60) });

    const res = await asUser(request(app()).get('/project/translations'), key.key, user.email);

    expect(res.body.data.translations.map((t: { fr: string }) => t.fr)).toEqual(['Recent']);
  });

  it('hides rows that were never used (null last_used_at)', async () => {
    const { key, user } = await projectFor();
    await createFrenchRow(key.key, { fr: 'NeverUsed', last_used_at: null });

    const res = await asUser(request(app()).get('/project/translations'), key.key, user.email);

    expect(res.body.data.translations).toHaveLength(0);
  });

  it('serves an English-primary project from the English table', async () => {
    const { key, user } = await projectFor({ primary_language: 'en', supported_languages: 'fr' });
    await createEnglishRow(key.key, { en: 'Hello', fr: 'Bonjour', last_used_at: today() });

    const res = await asUser(request(app()).get('/project/translations'), key.key, user.email);

    expect(res.body.data.primaryLanguage).toBe('en');
    expect(res.body.data.translations[0].en).toBe('Hello');
  });

  it('400s when the project primary language is not a language at all', async () => {
    const { key, user } = await projectFor({ primary_language: 'klingon' });

    const res = await asUser(request(app()).get('/project/translations'), key.key, user.email);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid primary language/);
  });

  it('never returns another project rows', async () => {
    const { key, user } = await projectFor();
    const other = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Mine', last_used_at: today() });
    await createFrenchRow(other.key, { fr: 'Theirs', last_used_at: today() });

    const res = await asUser(request(app()).get('/project/translations'), key.key, user.email);

    expect(res.body.data.translations.map((t: { fr: string }) => t.fr)).toEqual(['Mine']);
  });
});

describe('PUT /project/translations/:id', () => {
  it('updates one language cell and bumps the refresh cursor', async () => {
    const { key, user } = await projectFor();
    const row = await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await asUser(request(app()).put(`/project/translations/${row.id}`), key.key, user.email).send(
      { language: 'en', value: 'Hello there' },
    );

    expect(res.status).toBe(200);
    const after = await prisma.translations.findUnique({ where: { id: row.id } });
    expect(after?.t_en).toBe('Hello there');
    const apiKeyAfter = await prisma.translationsApiKeys.findUnique({ where: { key: key.key } });
    expect(apiKeyAfter?.last_translation_updated_at).toBeTruthy();
  });

  it('400s on an unknown language code', async () => {
    const { key, user } = await projectFor();
    const row = await createFrenchRow(key.key, { fr: 'Bonjour' });

    const res = await asUser(request(app()).put(`/project/translations/${row.id}`), key.key, user.email).send(
      { language: 'klingon', value: 'x' },
    );

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Invalid request body');
  });

  it('400s when the user does not own the project', async () => {
    const key = await createApiKey();
    const user = await createUser();
    const row = await createFrenchRow(key.key, { fr: 'Bonjour' });

    const res = await asUser(request(app()).put(`/project/translations/${row.id}`), key.key, user.email).send(
      { language: 'en', value: 'x' },
    );

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Project not found');
  });

  it('cannot update a row owned by another api key', async () => {
    const { key, user } = await projectFor();
    const other = await createApiKey();
    const theirRow = await createFrenchRow(other.key, { fr: 'Theirs', en: 'Theirs' });

    const res = await asUser(
      request(app()).put(`/project/translations/${theirRow.id}`),
      key.key,
      user.email,
    ).send({ language: 'en', value: 'HACKED' });

    // 500, not 403/404: prisma.update throws RecordNotFound when the api_key in the
    // where clause does not match. Tenant isolation holds — see the assertion below —
    // but the status is wrong for what happened.
    expect(res.status).toBe(500);
    const after = await prisma.translations.findUnique({ where: { id: theirRow.id } });
    expect(after?.t_en).toBe('Theirs');
  });

  // v2 branched on the primary language here because it chose the table, and silently did
  // nothing when it was neither fr nor en. A row is addressed by (id, api_key) alone now.
  it('updates a row on a project whose primary language is not a language at all', async () => {
    const { key, user } = await projectFor({ primary_language: 'klingon' });
    const row = await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await asUser(request(app()).put(`/project/translations/${row.id}`), key.key, user.email).send(
      { language: 'en', value: 'Hello there' },
    );

    expect(res.status).toBe(200);
    expect((await prisma.translations.findUnique({ where: { id: row.id } }))?.t_en).toBe('Hello there');
  });
});

describe('GET /project/languages', () => {
  it('answers with the stored languages and lets an empty project choose its primary', async () => {
    const { key, user } = await projectFor({ primary_language: 'fr', supported_languages: 'en,es' });

    const res = await asUser(request(app()).get('/project/languages'), key.key, user.email);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      primaryLanguage: 'fr',
      supportedLanguages: ['en', 'es'],
      canChangePrimary: true,
    });
  });

  it('freezes the primary language as soon as the project holds one translation', async () => {
    const { key, user } = await projectFor();
    await createFrenchRow(key.key, { fr: 'Bonjour' });

    const res = await asUser(request(app()).get('/project/languages'), key.key, user.email);

    expect(res.body.data.canChangePrimary).toBe(false);
  });

  /**
   * The dashboard lists only the rows used in the last 30 days. The freeze must not follow
   * that window: an old row still pins `source_lang`, so a project that looks empty on
   * screen can still be one that cannot change its primary language.
   */
  it('freezes the primary language for a row that fell out of the 30-day window', async () => {
    const { key, user } = await projectFor();
    await createFrenchRow(key.key, { fr: 'Bonjour', last_used_at: daysAgo(120) });

    const res = await asUser(request(app()).get('/project/languages'), key.key, user.email);

    expect(res.body.data.canChangePrimary).toBe(false);
  });

  it('answers with a null primary language on a project no client has ever used', async () => {
    const { key, user } = await projectFor({ primary_language: null, supported_languages: null });

    const res = await asUser(request(app()).get('/project/languages'), key.key, user.email);

    expect(res.body.data.primaryLanguage).toBeNull();
    expect(res.body.data.supportedLanguages).toEqual([]);
  });

  it('400s when the user does not own the project', async () => {
    const key = await createApiKey();
    const user = await createUser();

    const res = await asUser(request(app()).get('/project/languages'), key.key, user.email);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Project not found');
  });

  it('rejects a request with a valid bearer token but no user JWT', async () => {
    const key = await createApiKey();
    const res = await request(app()).get('/project/languages').set(auth(key.key));
    expect(res.status).toBe(401);
  });
});

describe('PUT /project/languages', () => {
  it('replaces the supported list and bumps the refresh cursor', async () => {
    const { key, user } = await projectFor({ supported_languages: 'en,es' });

    const res = await asUser(request(app()).put('/project/languages'), key.key, user.email).send({
      languages: ['en', 'de'],
    });

    expect(res.status).toBe(200);
    expect(res.body.data.supportedLanguages).toEqual(['en', 'de']);
    const after = await prisma.translationsApiKeys.findUnique({ where: { key: key.key } });
    expect(after?.supported_languages).toBe('en,de');
    expect(after?.last_translation_updated_at).toBeTruthy();
  });

  it('stores an empty list when every language is unchecked', async () => {
    const { key, user } = await projectFor({ supported_languages: 'en,es' });

    const res = await asUser(request(app()).put('/project/languages'), key.key, user.email).send({
      languages: [],
    });

    expect(res.status).toBe(200);
    expect(
      (await prisma.translationsApiKeys.findUnique({ where: { key: key.key } }))?.supported_languages,
    ).toBe('');
  });

  it('canonicalises a v2 code and drops the duplicate it collides with', async () => {
    const { key, user } = await projectFor();

    const res = await asUser(request(app()).put('/project/languages'), key.key, user.email)
      .set({ Version: '2.6.2' })
      .send({ languages: ['cn', 'zh-Hans', 'cz'] });

    expect(res.status).toBe(200);
    expect(
      (await prisma.translationsApiKeys.findUnique({ where: { key: key.key } }))?.supported_languages,
    ).toBe('zh-Hans,cs');
    // A v2 caller is answered in its own dialect, never in the stored spelling.
    expect(res.body.data.supportedLanguages).toEqual(['cn', 'cz']);
  });

  it('leaves the primary language alone when the body does not carry one', async () => {
    const { key, user } = await projectFor({ primary_language: 'fr', supported_languages: 'en' });

    await asUser(request(app()).put('/project/languages'), key.key, user.email).send({ languages: ['de'] });

    expect((await prisma.translationsApiKeys.findUnique({ where: { key: key.key } }))?.primary_language).toBe(
      'fr',
    );
  });

  it('sets the primary language while the project holds no translation', async () => {
    const { key, user } = await projectFor({ primary_language: 'fr', supported_languages: 'en' });

    const res = await asUser(request(app()).put('/project/languages'), key.key, user.email).send({
      primaryLanguage: 'de',
      languages: ['en', 'fr'],
    });

    expect(res.status).toBe(200);
    expect(res.body.data.primaryLanguage).toBe('de');
    expect((await prisma.translationsApiKeys.findUnique({ where: { key: key.key } }))?.primary_language).toBe(
      'de',
    );
  });

  it('sets the primary language on a project that never had one', async () => {
    const { key, user } = await projectFor({ primary_language: null });

    const res = await asUser(request(app()).put('/project/languages'), key.key, user.email).send({
      primaryLanguage: 'es',
      languages: ['en'],
    });

    expect(res.status).toBe(200);
    expect((await prisma.translationsApiKeys.findUnique({ where: { key: key.key } }))?.primary_language).toBe(
      'es',
    );
  });

  it('stores the primary language in v3 even when a v2 client names it', async () => {
    const { key, user } = await projectFor({ primary_language: null });

    await asUser(request(app()).put('/project/languages'), key.key, user.email)
      .set({ Version: '2.6.2' })
      .send({ primaryLanguage: 'cn', languages: [] });

    expect((await prisma.translationsApiKeys.findUnique({ where: { key: key.key } }))?.primary_language).toBe(
      'zh-Hans',
    );
  });

  it('refuses to change the primary language once the project has a translation', async () => {
    const { key, user } = await projectFor({ primary_language: 'fr', supported_languages: 'en' });
    await createFrenchRow(key.key, { fr: 'Bonjour' });

    const res = await asUser(request(app()).put('/project/languages'), key.key, user.email).send({
      primaryLanguage: 'de',
      languages: ['en', 'es'],
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('The primary language cannot be changed once the project has translations.');
    const after = await prisma.translationsApiKeys.findUnique({ where: { key: key.key } });
    expect(after?.primary_language).toBe('fr');
    // The whole request is refused — the supported list must not be saved either.
    expect(after?.supported_languages).toBe('en');
  });

  it('accepts a request that repeats the primary language it already has, with translations', async () => {
    const { key, user } = await projectFor({ primary_language: 'fr', supported_languages: 'en' });
    await createFrenchRow(key.key, { fr: 'Bonjour' });

    const res = await asUser(request(app()).put('/project/languages'), key.key, user.email).send({
      primaryLanguage: 'fr',
      languages: ['en', 'es'],
    });

    expect(res.status).toBe(200);
    expect(res.body.data.canChangePrimary).toBe(false);
    expect(
      (await prisma.translationsApiKeys.findUnique({ where: { key: key.key } }))?.supported_languages,
    ).toBe('en,es');
  });

  it('400s on an unknown language code', async () => {
    const { key, user } = await projectFor();

    const res = await asUser(request(app()).put('/project/languages'), key.key, user.email).send({
      languages: ['en', 'klingon'],
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Invalid request body');
  });

  it('400s on an unknown primary language code', async () => {
    const { key, user } = await projectFor();

    const res = await asUser(request(app()).put('/project/languages'), key.key, user.email).send({
      primaryLanguage: 'klingon',
      languages: ['en'],
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Invalid request body');
  });

  it('400s when the user does not own the project', async () => {
    const key = await createApiKey({ supported_languages: 'en' });
    const user = await createUser();

    const res = await asUser(request(app()).put('/project/languages'), key.key, user.email).send({
      languages: ['de'],
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Project not found');
    expect(
      (await prisma.translationsApiKeys.findUnique({ where: { key: key.key } }))?.supported_languages,
    ).toBe('en');
  });

  it('rejects a request with a valid bearer token but no user JWT', async () => {
    const key = await createApiKey();
    const res = await request(app())
      .put('/project/languages')
      .set(auth(key.key))
      .send({ languages: ['de'] });
    expect(res.status).toBe(401);
  });
});

describe('DELETE /project/translations/:id', () => {
  it('deletes the row', async () => {
    const { key, user } = await projectFor();
    const row = await createFrenchRow(key.key, { fr: 'Bonjour' });

    const res = await asUser(request(app()).delete(`/project/translations/${row.id}`), key.key, user.email);

    expect(res.status).toBe(200);
    expect(await prisma.translations.findUnique({ where: { id: row.id } })).toBeNull();
  });

  it('cannot delete a row owned by another api key', async () => {
    const { key, user } = await projectFor();
    const other = await createApiKey();
    const theirRow = await createFrenchRow(other.key, { fr: 'Theirs' });

    const res = await asUser(
      request(app()).delete(`/project/translations/${theirRow.id}`),
      key.key,
      user.email,
    );

    // 500 for the same reason as the update case above.
    expect(res.status).toBe(500);
    expect(await prisma.translations.findUnique({ where: { id: theirRow.id } })).not.toBeNull();
  });

  it('400s when the user does not own the project', async () => {
    const key = await createApiKey();
    const user = await createUser();
    const row = await createFrenchRow(key.key, { fr: 'Bonjour' });

    const res = await asUser(request(app()).delete(`/project/translations/${row.id}`), key.key, user.email);

    expect(res.status).toBe(400);
    expect(await prisma.translations.findUnique({ where: { id: row.id } })).not.toBeNull();
  });

  it('updates a cell on an English-primary project', async () => {
    const { key, user } = await projectFor({ primary_language: 'en', supported_languages: 'fr' });
    const row = await createEnglishRow(key.key, { en: 'Hello', fr: 'Bonjour' });

    const res = await asUser(request(app()).put(`/project/translations/${row.id}`), key.key, user.email).send(
      { language: 'fr', value: 'Salut' },
    );

    expect(res.status).toBe(200);
    const after = await prisma.translations.findUnique({ where: { id: row.id } });
    expect(after?.t_fr).toBe('Salut');
  });
});

describe('DELETE /project/translations/:id — English primary', () => {
  it('deletes from the English table', async () => {
    const { key, user } = await projectFor({ primary_language: 'en', supported_languages: 'fr' });
    const row = await createEnglishRow(key.key, { en: 'Hello' });

    const res = await asUser(request(app()).delete(`/project/translations/${row.id}`), key.key, user.email);

    expect(res.status).toBe(200);
    expect(await prisma.translations.findUnique({ where: { id: row.id } })).toBeNull();
  });
});
