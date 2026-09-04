import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

const translateWithAI = vi.hoisted(() => vi.fn());
vi.mock('~/utils/aiTranslation', () => ({ translateWithAI }));

import translateRouter from '~/controllers/translate';
import prisma from '~/prisma';
import { makeApp } from './helpers/app';
import { createApiKey, createFrenchRow, createRow, findRow, auth } from './helpers/factories';

/**
 * THE OTHER HALF OF THE DIALECT NEGOTIATION.
 *
 * `v2-wire-contract.test.ts` pins what a v2 client must keep receiving. This file pins what
 * a v3 client receives instead, and — the part neither file can check alone — that the two
 * answers differ for the SAME stored row. If the `Version` header were ignored, one of the
 * two files would go red.
 *
 * Like its v2 counterpart, every code here is a hard-coded literal and nothing is imported
 * from `i18n-keyless-core`: the constant would shift under the assertions at the core bump.
 */

/** The v3 spelling of the only two codes that moved. */
const V3_ONLY_LANGS = ['zh-Hans', 'cs'] as const;

const V3_VERSION_HEADER = { Version: '3.0.0' };
const V2_VERSION_HEADER = { Version: '2.6.2' };

const app = () => makeApp('/translate', translateRouter);
const v3Post = (key: string, body: Record<string, unknown>) =>
  request(app()).post('/translate/').set(auth(key)).set(V3_VERSION_HEADER).send(body);
const v3Get = (key: string, path: string) => request(app()).get(path).set(auth(key)).set(V3_VERSION_HEADER);
const v2Get = (key: string, path: string) => request(app()).get(path).set(auth(key)).set(V2_VERSION_HEADER);

beforeEach(() => {
  translateWithAI.mockReset();
  translateWithAI.mockImplementation(async ({ targetLanguages, key }) =>
    Object.fromEntries(targetLanguages.map((l: string) => [l, `${l.toUpperCase()}:${key}`])),
  );
});

describe('v3 wire contract: POST /translate', () => {
  it.each(V3_ONLY_LANGS)('accepts %s, the code v2 spelled differently', async (lang) => {
    const key = await createApiKey();

    const res = await v3Post(key.key, {
      key: 'Bonjour',
      languages: ['en', lang],
      primaryLanguage: 'fr',
    });

    expect(res.status).toBe(200);
    expect(res.body.data.translation[lang]).toBeTruthy();
  });

  it('accepts a language v2 never had', async () => {
    const key = await createApiKey();

    const res = await v3Post(key.key, {
      key: 'Bonjour',
      languages: ['th', 'vi', 'pt-BR'],
      primaryLanguage: 'fr',
    });

    expect(res.status).toBe(200);
    expect(res.body.data.translation['pt-BR']).toBe('PT-BR:Bonjour');
  });

  it('accepts a primary language v2 could not have, because it had no table for it', async () => {
    const key = await createApiKey({ primary_language: null });

    const res = await v3Post(key.key, {
      key: 'こんにちは',
      languages: ['en'],
      primaryLanguage: 'ja',
    });

    expect(res.status).toBe(200);
    const after = await prisma.translationsApiKeys.findUnique({ where: { key: key.key } });
    expect(after?.primary_language).toBe('ja');
    const row = await findRow({ api_key: key.key });
    expect(row?.source_lang).toBe('ja');
    expect(row?.t_ja).toBe('こんにちは');
  });

  it('accepts a v3 originLanguage (UGC) of zh-Hans', async () => {
    const key = await createApiKey();
    translateWithAI.mockResolvedValueOnce({ fr: 'Bonjour le monde' });

    const res = await v3Post(key.key, {
      key: '你好世界',
      languages: ['en'],
      primaryLanguage: 'fr',
      originLanguage: 'zh-Hans',
    });

    expect(res.status).toBe(200);
    expect(res.body.data.translation['zh-Hans']).toBe('你好世界');
    expect(res.body.data.translation.origin_language).toBe('zh-Hans');
  });

  // v3 added Indonesian, whose code is `id` — the key this payload has always used for the
  // row's primary key. The numeric id wins; Indonesian is still served by both dictionary
  // endpoints, which is where translations are actually read.
  it('keeps the row id under `id`, and Indonesian under `languages.id`', async () => {
    const key = await createApiKey({ supported_languages: 'id' });

    const res = await v3Post(key.key, {
      key: 'Bonjour',
      languages: ['id'],
      primaryLanguage: 'fr',
    });

    expect(res.status).toBe(200);
    expect(typeof res.body.data.translation.id).toBe('number');
    expect(res.body.data.translation.languages.id).toBe('ID:Bonjour');

    const dictionary = await v3Get(key.key, '/translate/id');
    expect(dictionary.body.data.translations).toEqual({ Bonjour: 'ID:Bonjour' });
  });

  // The dashboard reads every language from `languages`, so it must agree with the flat
  // keys everywhere they both exist — and cover the one code they cannot.
  it('mirrors every flat language key in the languages map', async () => {
    const key = await createApiKey({ supported_languages: 'en,zh-Hans' });

    const res = await v3Post(key.key, {
      key: 'Bonjour',
      languages: ['en', 'zh-Hans'],
      primaryLanguage: 'fr',
    });

    const row = res.body.data.translation;
    expect(row.languages.en).toBe(row.en);
    expect(row.languages['zh-Hans']).toBe(row['zh-Hans']);
    expect(row.languages.fr).toBe(row.fr);
    expect(row.languages).toHaveProperty('id');
  });
});

describe('v3 wire contract: GET /translate/ (all languages)', () => {
  it('keys the payload with the v3 codes', async () => {
    const key = await createApiKey({ supported_languages: 'en,zh-Hans,cs' });
    await createRow(key.key, 'fr', {
      fr: 'Bonjour',
      en: 'Hello',
      'zh-Hans': '你好',
      cs: 'Ahoj',
    });

    const res = await v3Get(key.key, '/translate/');

    expect(res.status).toBe(200);
    expect(res.body.data.translations['zh-Hans']).toEqual({ Bonjour: '你好' });
    expect(res.body.data.translations.cs).toEqual({ Bonjour: 'Ahoj' });
    expect(res.body.data.translations).not.toHaveProperty('cn');
    expect(res.body.data.translations).not.toHaveProperty('cz');
  });

  it('serves the single-language dictionary for zh-Hans', async () => {
    const key = await createApiKey({ supported_languages: 'zh-Hans' });
    await createRow(key.key, 'fr', { fr: 'Bonjour', 'zh-Hans': '你好' });

    const res = await v3Get(key.key, '/translate/zh-Hans');

    expect(res.status).toBe(200);
    expect(res.body.data.translations).toEqual({ Bonjour: '你好' });
  });
});

/**
 * The negotiation itself. One row, one project, two clients — and two different answers.
 * These are the assertions that fail if the `Version` header stops being read.
 */
describe('dialect negotiation on the Version header', () => {
  it('answers the same row in each client own dialect', async () => {
    const key = await createApiKey({ supported_languages: 'en,cn,cz' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello', cn: '你好', cz: 'Ahoj' });

    const v2 = await v2Get(key.key, '/translate/');
    const v3 = await v3Get(key.key, '/translate/');

    expect(Object.keys(v2.body.data.translations).sort()).toEqual(['cn', 'cz', 'en', 'fr']);
    expect(Object.keys(v3.body.data.translations).sort()).toEqual(['cs', 'en', 'fr', 'zh-Hans']);
    // same values, only the keys move
    expect(v2.body.data.translations.cn).toEqual(v3.body.data.translations['zh-Hans']);
    expect(v2.body.data.translations.cz).toEqual(v3.body.data.translations.cs);
  });

  it('resolves cn and zh-Hans to the same stored column', async () => {
    const key = await createApiKey({ supported_languages: 'cn' });
    await createFrenchRow(key.key, { fr: 'Bonjour', cn: '你好' });

    const v2 = await v2Get(key.key, '/translate/cn');
    const v3 = await v3Get(key.key, '/translate/zh-Hans');

    expect(v2.body.data.translations).toEqual({ Bonjour: '你好' });
    expect(v3.body.data.translations).toEqual({ Bonjour: '你好' });
  });

  it('treats a client that sends no Version header as v2', async () => {
    const key = await createApiKey({ supported_languages: 'cn' });
    await createFrenchRow(key.key, { fr: 'Bonjour', cn: '你好' });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    expect(res.body.data.translations.cn).toEqual({ Bonjour: '你好' });
    expect(res.body.data.translations).not.toHaveProperty('zh-Hans');
  });

  it('treats an unparseable Version header as v2', async () => {
    const key = await createApiKey({ supported_languages: 'cn' });
    await createFrenchRow(key.key, { fr: 'Bonjour', cn: '你好' });

    const res = await request(app()).get('/translate/').set(auth(key.key)).set({ Version: 'nightly' });

    expect(res.body.data.translations.cn).toEqual({ Bonjour: '你好' });
  });

  it('stamps last_used through either dialect of the primary language', async () => {
    const key = await createApiKey({ primary_language: 'zh-Hans', supported_languages: 'en' });
    await createRow(key.key, 'zh-Hans', { 'zh-Hans': '你好', en: 'Hello' });

    const res = await request(app())
      .post('/translate/last-used-translations')
      .set(auth(key.key))
      .set(V2_VERSION_HEADER)
      .send({ primaryLanguage: 'cn', translationsUsage: { 你好: '2026-08-04' } });

    expect(res.status).toBe(200);
    expect((await findRow({ api_key: key.key }))?.last_used_at).toBe('2026-08-04');
  });

  it('gives a v2 client the source text of a primary language v2 never had', async () => {
    // `da` is not one of v2's 19 codes, so it has no key of its own in a v2 payload — the
    // row would otherwise come back with no source text at all.
    const key = await createApiKey({ primary_language: 'da', supported_languages: 'en' });
    await createRow(key.key, 'da', { da: 'Hej', en: 'Hello' });

    const res = await request(app())
      .post('/translate/')
      .set(auth(key.key))
      .set(V2_VERSION_HEADER)
      .send({ key: 'Hej', languages: ['en'], primaryLanguage: 'da' });

    expect(res.status).toBe(200);
    expect(res.body.data.translation.da).toBe('Hej');
    expect(res.body.data.translation.en).toBe('Hello');
  });
});
