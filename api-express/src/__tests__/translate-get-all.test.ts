import { describe, it, expect } from 'vitest';
import request from 'supertest';
import translateRouter from '~/controllers/translate';
import { makeApp } from './helpers/app';
import { createApiKey, createFrenchRow, createEnglishRow, createRow, auth } from './helpers/factories';

const app = () => makeApp('/translate', translateRouter);

describe('GET /translate/ — every language at once (node SDK)', () => {
  it('keys the payload by language code, from supported_languages plus the primary', async () => {
    const key = await createApiKey({ supported_languages: 'en,es' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello', es: 'Hola' });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    expect(res.status).toBe(200);
    expect(Object.keys(res.body.data.translations).sort()).toEqual(['en', 'es', 'fr']);
    expect(res.body.data.translations.en).toEqual({ Bonjour: 'Hello' });
    expect(res.body.data.translations.es).toEqual({ Bonjour: 'Hola' });
  });

  // Regression guard: the primary language used to be seeded as a key and then never
  // filled, because the fill loop iterated supportedLanguages only.
  it('fills the primary language even when it is not listed in supported_languages', async () => {
    const key = await createApiKey({ supported_languages: 'en' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    expect(res.body.data.translations.fr).toEqual({ Bonjour: 'Bonjour' });
  });

  it('fills the primary language when it IS listed in supported_languages', async () => {
    const key = await createApiKey({ supported_languages: 'fr,en' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    expect(res.body.data.translations.fr).toEqual({ Bonjour: 'Bonjour' });
  });

  it('omits a language that is not in supported_languages', async () => {
    const key = await createApiKey({ supported_languages: 'en' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello', es: 'Hola' });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    expect(res.body.data.translations.es).toBeUndefined();
  });

  it('emits an empty string for a supported language with no translation', async () => {
    const key = await createApiKey({ supported_languages: 'en,de' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello', de: null });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    expect(res.body.data.translations.de).toEqual({ Bonjour: '' });
  });

  it('applies the __context suffix across every language', async () => {
    const key = await createApiKey({ supported_languages: 'en' });
    await createFrenchRow(key.key, { fr: '8 heures', context: 'time', en: '8 AM' });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    expect(res.body.data.translations.en).toEqual({ '8 heures__time': '8 AM' });
    expect(res.body.data.translations.fr).toEqual({ '8 heures__time': '8 heures' });
  });

  it('addresses UGC rows by their raw origin text in every language', async () => {
    const key = await createApiKey({ supported_languages: 'en,es' });
    await createFrenchRow(key.key, {
      fr: 'Bonjour le monde',
      es: 'Hola mundo',
      en: 'Hello world',
      origin_language: 'es',
    });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    expect(res.body.data.translations.en).toEqual({
      'Bonjour le monde': 'Hello world',
      'Hola mundo': 'Hello world',
    });
    // the origin language's own cell holds the raw UGC
    expect(res.body.data.translations.es).toEqual({
      'Bonjour le monde': 'Hola mundo',
      'Hola mundo': 'Hola mundo',
    });
  });

  it('scopes to a namespace when asked', async () => {
    const key = await createApiKey({ supported_languages: 'en' });
    await createFrenchRow(key.key, { fr: 'Payer', namespace: 'checkout', en: 'Pay' });
    await createFrenchRow(key.key, { fr: 'Bonjour', namespace: 'default', en: 'Hello' });

    const res = await request(app()).get('/translate/').query({ namespace: 'checkout' }).set(auth(key.key));

    expect(res.body.data.translations.en).toEqual({ Payer: 'Pay' });
  });

  it('never leaks another api key rows', async () => {
    const mine = await createApiKey({ supported_languages: 'en' });
    const theirs = await createApiKey({ supported_languages: 'en' });
    await createFrenchRow(mine.key, { fr: 'Bonjour', en: 'Hello' });
    await createFrenchRow(theirs.key, { fr: 'Secret', en: 'Secret' });

    const res = await request(app()).get('/translate/').set(auth(mine.key));

    expect(res.body.data.translations.en).toEqual({ Bonjour: 'Hello' });
  });

  it('serves an English-primary project from the English table', async () => {
    const key = await createApiKey({ primary_language: 'en', supported_languages: 'fr' });
    await createEnglishRow(key.key, { en: 'Hello', fr: 'Bonjour' });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    expect(res.body.data.translations.fr).toEqual({ Hello: 'Bonjour' });
    expect(res.body.data.translations.en).toEqual({ Hello: 'Hello' });
  });

  it('returns an empty dictionary set when the project has no primary language', async () => {
    const key = await createApiKey({ primary_language: null, supported_languages: 'en' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    expect(res.status).toBe(200);
    expect(res.body.data.translations.en).toEqual({});
  });

  // This is the case the empty-primary bug actually broke: a UGC row's key is the raw
  // origin text and its primary value is an AI translation, so an empty primary dictionary
  // made a client render untranslated Spanish to French users.
  it('resolves a UGC string in the primary language when primary is not in supported_languages', async () => {
    const key = await createApiKey({ supported_languages: 'en' });
    await createFrenchRow(key.key, {
      fr: 'Bonjour le monde',
      es: 'Hola mundo',
      en: 'Hello world',
      origin_language: 'es',
    });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    expect(res.body.data.translations.fr).toEqual({
      'Bonjour le monde': 'Bonjour le monde',
      'Hola mundo': 'Bonjour le monde',
    });
  });

  it('resolves a UGC string in the primary language for an English-primary project', async () => {
    const key = await createApiKey({ primary_language: 'en', supported_languages: 'fr' });
    await createEnglishRow(key.key, {
      en: 'Hello world',
      es: 'Hola mundo',
      fr: 'Bonjour le monde',
      origin_language: 'es',
    });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    expect(res.body.data.translations.en['Hola mundo']).toBe('Hello world');
  });

  it('does not duplicate the primary language when it IS listed in supported_languages', async () => {
    const key = await createApiKey({ supported_languages: 'fr,en' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    expect(Object.keys(res.body.data.translations).sort()).toEqual(['en', 'fr']);
  });

  it('emits no bucket for an empty language code from a trailing comma', async () => {
    const key = await createApiKey({ supported_languages: 'en,' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    // toHaveProperty('') would read '' as a path expression, so assert on the keys
    expect(Object.keys(res.body.data.translations).sort()).toEqual(['en', 'fr']);
    expect(Object.keys(res.body.data.translations)).not.toContain('');
  });
});

describe('GET /translate/ — other primary languages', () => {
  it('serves a project whose primary language is neither fr nor en', async () => {
    const key = await createApiKey({ primary_language: 'de', supported_languages: 'en' });
    await createRow(key.key, 'de', { de: 'Hallo', en: 'Hello' });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    expect(res.status).toBe(200);
    expect(res.body.data.translations.en).toEqual({ Hallo: 'Hello' });
    expect(res.body.data.translations.de).toEqual({ Hallo: 'Hallo' });
  });

  it('400s when the project primary language is not a language at all', async () => {
    const key = await createApiKey({ primary_language: 'klingon', supported_languages: 'en' });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid primary language: klingon/);
  });

  it('short-circuits an English-primary project when the client is fresh', async () => {
    const key = await createApiKey({ primary_language: 'en', supported_languages: 'fr' });
    await createEnglishRow(key.key, { en: 'Hello', fr: 'Bonjour' });

    const res = await request(app())
      .get('/translate/')
      .query({ last_refresh: String(Date.now() + 1000 * 60 * 60) })
      .set(auth(key.key));

    expect(res.status).toBe(200);
    expect(res.body.data.translations.fr).toEqual({});
  });
});

describe('GET /translate/ — French-primary delta cursor', () => {
  it('short-circuits when the client is fresher than the data', async () => {
    const key = await createApiKey({ supported_languages: 'en' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await request(app())
      .get('/translate/')
      .query({ last_refresh: String(Date.now() + 1000 * 60 * 60) })
      .set(auth(key.key));

    expect(res.status).toBe(200);
    expect(res.body.data.translations.en).toEqual({});
  });

  it('returns the full payload when the client is stale', async () => {
    const key = await createApiKey({ supported_languages: 'en' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await request(app()).get('/translate/').query({ last_refresh: '1' }).set(auth(key.key));

    expect(res.body.data.translations.en).toEqual({ Bonjour: 'Hello' });
  });
});

describe('GET /translate/ — odd supported_languages values', () => {
  // The dictionary is seeded by reducing over supported_languages, so every language in
  // the fill loop always has a bucket. These pin that no value can break the reduce.
  it('tolerates a trailing comma producing an empty language code', async () => {
    const key = await createApiKey({ supported_languages: 'en,' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    expect(res.status).toBe(200);
    expect(res.body.data.translations.en).toEqual({ Bonjour: 'Hello' });
  });

  it('tolerates a duplicated language', async () => {
    const key = await createApiKey({ supported_languages: 'en,en' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    expect(res.status).toBe(200);
    expect(res.body.data.translations.en).toEqual({ Bonjour: 'Hello' });
  });

  it('tolerates an empty supported_languages', async () => {
    const key = await createApiKey({ supported_languages: '' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    expect(res.status).toBe(200);
  });

  it('tolerates a prototype-polluting language name', async () => {
    const key = await createApiKey({ supported_languages: '__proto__,en' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await request(app()).get('/translate/').set(auth(key.key));

    expect(res.status).toBe(200);
    expect(res.body.data.translations.en).toEqual({ Bonjour: 'Hello' });
    expect(({} as Record<string, unknown>).Bonjour).toBeUndefined();
  });
});
