import { describe, it, expect } from 'vitest';
import request from 'supertest';
import translateRouter from '~/controllers/translate';
import { makeApp } from './helpers/app';
import { createApiKey, createFrenchRow, createEnglishRow, createRow, auth } from './helpers/factories';

const app = () => makeApp('/translate', translateRouter);

describe('GET /translate/:lang — the single-language dictionary (react SDK)', () => {
  it('returns an empty dictionary when the project has no primary language yet', async () => {
    const key = await createApiKey({ primary_language: null });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await request(app()).get('/translate/en').set(auth(key.key));

    expect(res.status).toBe(200);
    expect(res.body.data.translations).toEqual({});
    expect(res.body.data.lastRefresh).toBeNull();
  });

  it('keys the dictionary by the primary-language source text', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });
    await createFrenchRow(key.key, { fr: 'Au revoir', en: 'Goodbye' });

    const res = await request(app()).get('/translate/en').set(auth(key.key));

    expect(res.body.data.translations).toEqual({ Bonjour: 'Hello', 'Au revoir': 'Goodbye' });
  });

  it('suffixes the key with __context when the row has a context', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: '8 heures', context: 'duration', en: '8 hours' });
    await createFrenchRow(key.key, { fr: '8 heures', context: 'time', en: '8 AM' });

    const res = await request(app()).get('/translate/en').set(auth(key.key));

    expect(res.body.data.translations).toEqual({
      '8 heures__duration': '8 hours',
      '8 heures__time': '8 AM',
    });
  });

  it('emits an empty string, not null, for a language with no translation', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: null });

    const res = await request(app()).get('/translate/en').set(auth(key.key));

    expect(res.body.data.translations).toEqual({ Bonjour: '' });
  });

  it('scopes the dictionary to the requested namespace', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Payer', namespace: 'checkout', en: 'Pay' });
    await createFrenchRow(key.key, { fr: 'Bonjour', namespace: 'default', en: 'Hello' });

    const res = await request(app()).get('/translate/en').query({ namespace: 'checkout' }).set(auth(key.key));

    expect(res.body.data.translations).toEqual({ Payer: 'Pay' });
  });

  it('defaults to the "default" namespace when none is given', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Payer', namespace: 'checkout', en: 'Pay' });
    await createFrenchRow(key.key, { fr: 'Bonjour', namespace: 'default', en: 'Hello' });

    const res = await request(app()).get('/translate/en').set(auth(key.key));

    expect(res.body.data.translations).toEqual({ Bonjour: 'Hello' });
  });

  it('never leaks rows belonging to another api key', async () => {
    const mine = await createApiKey();
    const theirs = await createApiKey();
    await createFrenchRow(mine.key, { fr: 'Bonjour', en: 'Hello' });
    await createFrenchRow(theirs.key, { fr: 'Secret', en: 'Secret' });

    const res = await request(app()).get('/translate/en').set(auth(mine.key));

    expect(res.body.data.translations).toEqual({ Bonjour: 'Hello' });
  });

  it('reads from the English table when the primary language is en', async () => {
    const key = await createApiKey({ primary_language: 'en', supported_languages: 'fr' });
    await createEnglishRow(key.key, { en: 'Hello', fr: 'Bonjour' });

    const res = await request(app()).get('/translate/fr').set(auth(key.key));

    expect(res.body.data.translations).toEqual({ Hello: 'Bonjour' });
  });

  describe('UGC rows (origin_language)', () => {
    it('also addresses the row by its raw origin text', async () => {
      const key = await createApiKey();
      // "Hola mundo" was written in Spanish; "Bonjour le monde" is its AI translation
      // into the primary language, and is the row key.
      await createFrenchRow(key.key, {
        fr: 'Bonjour le monde',
        es: 'Hola mundo',
        en: 'Hello world',
        origin_language: 'es',
      });

      const res = await request(app()).get('/translate/en').set(auth(key.key));

      expect(res.body.data.translations).toEqual({
        'Bonjour le monde': 'Hello world',
        'Hola mundo': 'Hello world',
      });
    });

    it('carries the context suffix onto the origin-text key too', async () => {
      const key = await createApiKey();
      await createFrenchRow(key.key, {
        fr: 'Bonjour le monde',
        context: 'greeting',
        es: 'Hola mundo',
        en: 'Hello world',
        origin_language: 'es',
      });

      const res = await request(app()).get('/translate/en').set(auth(key.key));

      expect(res.body.data.translations).toEqual({
        'Bonjour le monde__greeting': 'Hello world',
        'Hola mundo__greeting': 'Hello world',
      });
    });

    it('handles several origin languages on one row', async () => {
      const key = await createApiKey();
      await createFrenchRow(key.key, {
        fr: 'Bonjour le monde',
        es: 'Hola mundo',
        it: 'Ciao mondo',
        en: 'Hello world',
        origin_language: 'es,it',
      });

      const res = await request(app()).get('/translate/en').set(auth(key.key));

      expect(res.body.data.translations).toEqual({
        'Bonjour le monde': 'Hello world',
        'Hola mundo': 'Hello world',
        'Ciao mondo': 'Hello world',
      });
    });
  });

  describe('last_refresh delta cursor', () => {
    it('short-circuits with an empty payload when the client is fresher than the data', async () => {
      const key = await createApiKey();
      await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

      // The handler compares against max(updated_at) + a 10 minute buffer.
      const future = Date.now() + 1000 * 60 * 60;
      const res = await request(app())
        .get('/translate/en')
        .query({ last_refresh: String(future) })
        .set(auth(key.key));

      expect(res.status).toBe(200);
      expect(res.body.data.translations).toEqual({});
      expect(res.body.data.lastRefresh).toBeTruthy();
    });

    it('short-circuits an empty namespace, which has no most-recent change at all', async () => {
      const key = await createApiKey();
      await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

      const res = await request(app())
        .get('/translate/en')
        .query({ namespace: 'never-written', last_refresh: '1' })
        .set(auth(key.key));

      expect(res.status).toBe(200);
      expect(res.body.data.translations).toEqual({});
    });

    it('returns the full dictionary when the client is stale', async () => {
      const key = await createApiKey();
      await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

      const res = await request(app()).get('/translate/en').query({ last_refresh: '1' }).set(auth(key.key));

      expect(res.body.data.translations).toEqual({ Bonjour: 'Hello' });
    });

    it('returns the full dictionary when no last_refresh is sent', async () => {
      const key = await createApiKey();
      await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

      const res = await request(app()).get('/translate/en').set(auth(key.key));

      expect(res.body.data.translations).toEqual({ Bonjour: 'Hello' });
    });
  });
});

describe('GET /translate/:lang — English primary and unsupported primaries', () => {
  it('short-circuits an English-primary project when the client is fresh', async () => {
    const key = await createApiKey({ primary_language: 'en', supported_languages: 'fr' });
    await createEnglishRow(key.key, { en: 'Hello', fr: 'Bonjour' });

    const res = await request(app())
      .get('/translate/fr')
      .query({ last_refresh: String(Date.now() + 1000 * 60 * 60) })
      .set(auth(key.key));

    expect(res.status).toBe(200);
    expect(res.body.data.translations).toEqual({});
  });

  it('returns the dictionary for an English-primary project when the client is stale', async () => {
    const key = await createApiKey({ primary_language: 'en', supported_languages: 'fr' });
    await createEnglishRow(key.key, { en: 'Hello', fr: 'Bonjour' });

    const res = await request(app()).get('/translate/fr').query({ last_refresh: '1' }).set(auth(key.key));

    expect(res.body.data.translations).toEqual({ Hello: 'Bonjour' });
  });

  // Any of the 48 languages can now be the primary one, so `de` is served rather than
  // refused. primary_language stays a free-form column, so a value that is no language at
  // all is still representable — and still a 400.
  it('serves a project whose primary language is neither fr nor en', async () => {
    const key = await createApiKey({ primary_language: 'de', supported_languages: 'en' });
    await createRow(key.key, 'de', { de: 'Hallo', en: 'Hello' });

    const res = await request(app()).get('/translate/en').set(auth(key.key));

    expect(res.status).toBe(200);
    expect(res.body.data.translations).toEqual({ Hallo: 'Hello' });
  });

  // The path param is a wire code and is looked up as one; a code with no column at all
  // yields an empty value rather than a 400, exactly as v2 did for an unknown column.
  it('serves an empty dictionary for a language code that has no column', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await request(app()).get('/translate/klingon').set(auth(key.key));

    expect(res.status).toBe(200);
    expect(res.body.data.translations).toEqual({ Bonjour: '' });
  });

  it('400s when the project primary language is not a language at all', async () => {
    const key = await createApiKey({ primary_language: 'klingon', supported_languages: 'en' });

    const res = await request(app()).get('/translate/en').set(auth(key.key));

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid primary language: klingon/);
  });
});
