import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

const translateWithAI = vi.hoisted(() => vi.fn());
vi.mock('~/utils/aiTranslation', () => ({ translateWithAI }));

import translateRouter from '~/controllers/translate';
import prisma from '~/prisma';
import { makeApp } from './helpers/app';
import { createApiKey, createEnglishRow, auth } from './helpers/factories';

/**
 * The English-primary half of POST /translate. It is a near-copy of the French half
 * (there is one table per primary language), and the two are intentionally duplicated in
 * the controller — so both need characterising before they are merged.
 */
const app = () => makeApp('/translate', translateRouter);

const post = (key: string, body: Record<string, unknown>) =>
  request(app()).post('/translate/').set(auth(key)).send(body);

const enKey = () => createApiKey({ primary_language: 'en', supported_languages: 'fr' });

beforeEach(() => {
  translateWithAI.mockReset();
  translateWithAI.mockImplementation(async ({ targetLanguages, key }) =>
    Object.fromEntries(targetLanguages.map((l: string) => [l, `${l.toUpperCase()}:${key}`])),
  );
});

describe('POST /translate — English primary', () => {
  it('creates the row in the English table and fills the requested languages', async () => {
    const key = await enKey();
    const res = await post(key.key, { key: 'Hello', languages: ['fr', 'es'], primaryLanguage: 'en' });

    expect(res.status).toBe(200);
    expect(res.body.data.translation.en).toBe('Hello');
    expect(res.body.data.translation.fr).toBe('FR:Hello');
    expect(res.body.data.translation.es).toBe('ES:Hello');

    expect(await prisma.translations.count({ where: { source_lang: 'en' } })).toBe(1);
    expect(await prisma.translations.count({ where: { source_lang: 'fr' } })).toBe(0);
  });

  it('does not call the AI for a key it already has', async () => {
    const key = await enKey();
    await createEnglishRow(key.key, { en: 'Hello', fr: 'Bonjour' });

    const res = await post(key.key, { key: 'Hello', languages: ['fr'], primaryLanguage: 'en' });

    expect(res.body.data.translation.fr).toBe('Bonjour');
    expect(translateWithAI).not.toHaveBeenCalled();
  });

  it('only asks for the missing languages', async () => {
    const key = await enKey();
    await createEnglishRow(key.key, { en: 'Hello', fr: 'Bonjour' });

    await post(key.key, { key: 'Hello', languages: ['fr', 'es'], primaryLanguage: 'en' });

    expect(translateWithAI.mock.calls[0][0].targetLanguages).toEqual(['es']);
    expect(translateWithAI.mock.calls[0][0].sourceLanguage).toBe('en');
  });

  it('treats a different context as a different row', async () => {
    const key = await enKey();
    await post(key.key, { key: '8 hours', context: 'duration', languages: ['fr'], primaryLanguage: 'en' });
    await post(key.key, { key: '8 hours', context: 'time', languages: ['fr'], primaryLanguage: 'en' });

    expect(await prisma.translations.count({ where: { source_lang: 'en' } })).toBe(2);
  });

  it('stores under the requested namespace and reuses across namespaces', async () => {
    const key = await enKey();
    await createEnglishRow(key.key, { en: 'Pay', namespace: 'default', fr: 'Payer' });

    const res = await post(key.key, {
      key: 'Pay',
      namespace: 'checkout',
      languages: ['fr'],
      primaryLanguage: 'en',
    });

    expect(res.body.data.translation.namespace).toBe('checkout');
    expect(res.body.data.translation.fr).toBe('Payer');
    expect(translateWithAI).not.toHaveBeenCalled();
  });

  it('honours forceTemporary', async () => {
    const key = await enKey();
    const res = await post(key.key, {
      key: 'Hello',
      languages: ['fr'],
      primaryLanguage: 'en',
      forceTemporary: { fr: 'Salut à toi' },
    });

    expect(res.body.data.translation.fr).toBe('Salut à toi');
    expect(translateWithAI).not.toHaveBeenCalled();
  });

  it('records supported_languages and a refresh cursor', async () => {
    const key = await enKey();
    await post(key.key, { key: 'Hello', languages: ['fr', 'es'], primaryLanguage: 'en' });

    const after = await prisma.translationsApiKeys.findUnique({ where: { key: key.key } });
    expect(after?.supported_languages).toBe('fr,es');
    expect(after?.last_translation_updated_at).toBeTruthy();
  });

  it('counts llm tokens and stamps last_used_at', async () => {
    const key = await enKey();
    await post(key.key, { key: 'Hello', languages: ['fr'], primaryLanguage: 'en' });

    const row = await prisma.translations.findFirst({ where: { api_key: key.key } });
    expect(row?.llm_tokens).toBeGreaterThan(0);
    expect(row?.last_used_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('400s when the client claims fr on an English project', async () => {
    const key = await enKey();
    const res = await post(key.key, { key: 'Bonjour', languages: ['en'], primaryLanguage: 'fr' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid primary language/);
  });

  describe('UGC (originLanguage)', () => {
    it('translates the UGC into English and keys the row by it', async () => {
      const key = await enKey();
      const res = await post(key.key, {
        key: 'Hola mundo',
        languages: ['fr'],
        primaryLanguage: 'en',
        originLanguage: 'es',
      });

      expect(translateWithAI.mock.calls[0][0].targetLanguages).toEqual(['en']);
      expect(res.body.data.translation.en).toBe('EN:Hola mundo');
      expect(res.body.data.translation.es).toBe('Hola mundo');
      expect(res.body.data.translation.origin_language).toBe('es');
    });

    it('finds an already-seen UGC through its origin cell', async () => {
      const key = await enKey();
      await createEnglishRow(key.key, {
        en: 'Hello world',
        es: 'Hola mundo',
        fr: 'Bonjour le monde',
        origin_language: 'es',
      });

      const res = await post(key.key, {
        key: 'Hola mundo',
        languages: ['fr'],
        primaryLanguage: 'en',
        originLanguage: 'es',
      });

      expect(res.body.data.translation.en).toBe('Hello world');
      expect(translateWithAI).not.toHaveBeenCalled();
    });

    it('500s when the origin cannot be translated into English', async () => {
      const key = await enKey();
      translateWithAI.mockResolvedValueOnce({});

      const res = await post(key.key, {
        key: 'Hola mundo',
        languages: ['fr'],
        primaryLanguage: 'en',
        originLanguage: 'es',
      });

      expect(res.status).toBe(500);
      expect(res.body.error).toMatch(/Could not translate from es to en/);
    });

    it('never asks the AI to translate back into the origin language', async () => {
      const key = await enKey();
      await post(key.key, {
        key: 'Hola mundo',
        languages: ['fr', 'es'],
        primaryLanguage: 'en',
        originLanguage: 'es',
      });

      const targets = translateWithAI.mock.calls.flatMap((c) => c[0].targetLanguages);
      expect(targets).not.toContain('es');
    });

    it('adds a second origin language to a row already keyed by the same English text', async () => {
      const key = await enKey();
      await createEnglishRow(key.key, {
        en: 'Hello world',
        es: 'Hola mundo',
        origin_language: 'es',
      });
      translateWithAI.mockResolvedValueOnce({ en: 'Hello world' });

      const res = await post(key.key, {
        key: 'Ciao mondo',
        languages: ['fr'],
        primaryLanguage: 'en',
        originLanguage: 'it',
      });

      expect(res.body.data.translation.it).toBe('Ciao mondo');
      expect(res.body.data.translation.origin_language.split(',').sort()).toEqual(['es', 'it']);
    });
  });

  // The handler's trailing fallback is now a throw, not a 400 response: the zod schema
  // pins primaryLanguage to 'fr' | 'en' and both branches return before it, so reaching it
  // would be a programming error rather than a client one.
  it('returns from one of the two primary-language branches, never the fallback', async () => {
    const key = await enKey();
    const res = await post(key.key, { key: 'Hello', languages: ['fr'], primaryLanguage: 'en' });
    expect(res.status).toBe(200);
  });
});
