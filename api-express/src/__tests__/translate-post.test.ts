import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { encode as encodeGPTTokenizer } from 'gpt-tokenizer';

// Mistral is mocked for every test in this file: the real call costs money, needs a key,
// and is non-deterministic. The stub echoes a predictable "<LANG>:<text>" per language.
const translateWithAI = vi.hoisted(() => vi.fn());
vi.mock('~/utils/aiTranslation', () => ({ translateWithAI }));

import translateRouter from '~/controllers/translate';
import prisma from '~/prisma';
import { makeApp } from './helpers/app';
import { createApiKey, createFrenchRow, auth } from './helpers/factories';

const app = () => makeApp('/translate', translateRouter);

const post = (key: string, body: Record<string, unknown>) =>
  request(app()).post('/translate/').set(auth(key)).send(body);

beforeEach(() => {
  translateWithAI.mockReset();
  translateWithAI.mockImplementation(async ({ targetLanguages, key }) =>
    Object.fromEntries(targetLanguages.map((l: string) => [l, `${l.toUpperCase()}:${key}`])),
  );
});

describe('POST /translate — validation', () => {
  it('400s on a body that fails the zod schema', async () => {
    const key = await createApiKey();
    const res = await post(key.key, { key: 'Bonjour' }); // no languages / primaryLanguage
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Invalid request body');
  });

  // v2 pinned primaryLanguage to z.enum(['fr','en']) — narrower than AVAILABLE_LANGS,
  // because the primary language chose the table. v3 stores it as data, so any of the 48
  // can be the language a project is written in. A v2 client can only ever send fr or en,
  // so widening it cannot break one.
  it('accepts a primaryLanguage outside fr|en, which v2 rejected', async () => {
    const key = await createApiKey({ primary_language: 'de' });
    const res = await post(key.key, { key: 'Hallo', languages: ['en'], primaryLanguage: 'de' });
    expect(res.status).toBe(200);
    expect(res.body.data.translation.de).toBe('Hallo');
    expect(res.body.data.translation.en).toBe('EN:Hallo');
  });

  it('400s on a primaryLanguage that is not a language at all', async () => {
    const key = await createApiKey({ primary_language: 'klingon' });
    const res = await post(key.key, { key: 'nuqneH', languages: ['en'], primaryLanguage: 'klingon' });
    expect(res.status).toBe(400);
  });

  it('400s on an unknown language code', async () => {
    const key = await createApiKey();
    const res = await post(key.key, { key: 'Bonjour', languages: ['klingon'], primaryLanguage: 'fr' });
    expect(res.status).toBe(400);
  });

  it('400s on an empty key', async () => {
    const key = await createApiKey();
    const res = await post(key.key, { key: '', languages: ['en'], primaryLanguage: 'fr' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Missing translation key/);
  });

  it('accepts a 1500-char key — the guard trips at 2000', async () => {
    const key = await createApiKey();
    const res = await post(key.key, { key: 'a'.repeat(1500), languages: ['en'], primaryLanguage: 'fr' });
    expect(res.status).toBe(200);
  });

  it('400s on a key longer than 2000 chars', async () => {
    const key = await createApiKey();
    const res = await post(key.key, { key: 'a'.repeat(2001), languages: ['en'], primaryLanguage: 'fr' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/too long/);
    // the advertised limit must match the guard that actually trips
    expect(res.body.error).toContain('max 2000');
  });

  it('accepts a 215-char context — a screen description plus a style instruction', async () => {
    // The real case that was refused at 200: every coloured onboarding title of an app
    // carried the same 145-char instruction after its screen's context, and stayed untranslated.
    const key = await createApiKey();
    const context = 'Onboarding, screen 3: the title above the goal picker. '.padEnd(215, 'x');
    const res = await post(key.key, { key: 'Bonjour', context, languages: ['en'], primaryLanguage: 'fr' });
    expect(res.status).toBe(200);
  });

  it('accepts a context of exactly 1000 bytes', async () => {
    const key = await createApiKey();
    const res = await post(key.key, {
      key: 'Bonjour',
      context: 'c'.repeat(1000),
      languages: ['en'],
      primaryLanguage: 'fr',
    });
    expect(res.status).toBe(200);
  });

  it('400s on a context longer than 1000 bytes', async () => {
    const key = await createApiKey();
    const res = await post(key.key, {
      key: 'Bonjour',
      context: 'c'.repeat(1001),
      languages: ['en'],
      primaryLanguage: 'fr',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/context is too long/);
    expect(res.body.error).toContain('max 1000');
  });

  it('counts the context in UTF-8 bytes, not characters — the index holds bytes', async () => {
    const key = await createApiKey();
    // 400 characters, 1200 bytes: under a character cap, over the index budget.
    const res = await post(key.key, {
      key: 'Bonjour',
      context: '語'.repeat(400),
      languages: ['en'],
      primaryLanguage: 'fr',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('1200 bytes');
  });

  it('400s on a namespace longer than 200 chars', async () => {
    const key = await createApiKey();
    const res = await post(key.key, {
      key: 'Bonjour',
      namespace: 'n'.repeat(201),
      languages: ['en'],
      primaryLanguage: 'fr',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Namespace is too long/);
  });
});

describe('POST /translate — primary language binding', () => {
  it('adopts the primary language on a project that has none yet', async () => {
    const key = await createApiKey({ primary_language: null });
    const res = await post(key.key, { key: 'Bonjour', languages: ['en'], primaryLanguage: 'fr' });

    expect(res.status).toBe(200);
    const after = await prisma.translationsApiKeys.findUnique({ where: { key: key.key } });
    expect(after?.primary_language).toBe('fr');
  });

  // primary_language is free-form, so it can hold a value that is no language at all. The
  // mismatch message then has nothing to translate and echoes the stored value verbatim.
  it('reports the stored primary language verbatim when it is not a language', async () => {
    const key = await createApiKey({ primary_language: 'klingon' });
    const res = await post(key.key, { key: 'Bonjour', languages: ['en'], primaryLanguage: 'fr' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/expected klingon/);
  });

  it('400s when the client primary language disagrees with the stored one', async () => {
    const key = await createApiKey({ primary_language: 'fr' });
    const res = await post(key.key, { key: 'Hello', languages: ['fr'], primaryLanguage: 'en' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid primary language/);
  });
});

describe('POST /translate — the regular flow', () => {
  it('creates the row and fills every requested language via AI', async () => {
    const key = await createApiKey();
    const res = await post(key.key, { key: 'Bonjour', languages: ['en', 'es'], primaryLanguage: 'fr' });

    expect(res.status).toBe(200);
    expect(res.body.data.translation.fr).toBe('Bonjour');
    expect(res.body.data.translation.en).toBe('EN:Bonjour');
    expect(res.body.data.translation.es).toBe('ES:Bonjour');
    expect(translateWithAI).toHaveBeenCalledTimes(1);
  });

  it('does not call the AI again for a key it already has', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await post(key.key, { key: 'Bonjour', languages: ['en'], primaryLanguage: 'fr' });

    expect(res.status).toBe(200);
    expect(res.body.data.translation.en).toBe('Hello');
    expect(translateWithAI).not.toHaveBeenCalled();
  });

  it('only asks the AI for the languages that are missing', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    await post(key.key, { key: 'Bonjour', languages: ['en', 'es'], primaryLanguage: 'fr' });

    expect(translateWithAI).toHaveBeenCalledTimes(1);
    expect(translateWithAI.mock.calls[0][0].targetLanguages).toEqual(['es']);
  });

  it('treats a different context as a different row', async () => {
    const key = await createApiKey();
    await post(key.key, { key: '8 heures', context: 'time', languages: ['en'], primaryLanguage: 'fr' });
    await post(key.key, { key: '8 heures', context: 'duration', languages: ['en'], primaryLanguage: 'fr' });

    const rows = await prisma.translations.findMany({ where: { api_key: key.key } });
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.context).sort()).toEqual(['duration', 'time']);
  });

  it('records supported_languages and a refresh cursor on the api key', async () => {
    const key = await createApiKey({ supported_languages: null });
    await post(key.key, { key: 'Bonjour', languages: ['en', 'es'], primaryLanguage: 'fr' });

    const after = await prisma.translationsApiKeys.findUnique({ where: { key: key.key } });
    expect(after?.supported_languages).toBe('en,es');
    expect(after?.last_translation_updated_at).toBeTruthy();
  });

  it('stamps last_used_at on creation', async () => {
    const key = await createApiKey();
    await post(key.key, { key: 'Bonjour', languages: ['en'], primaryLanguage: 'fr' });

    const row = await prisma.translations.findFirst({ where: { api_key: key.key } });
    expect(row?.last_used_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('counts no tokens for a supported language the AI did not answer with', async () => {
    const key = await createApiKey();
    translateWithAI.mockResolvedValueOnce({ en: 'Hello' }); // asked for en and es, got en

    const res = await post(key.key, { key: 'Bonjour', languages: ['en', 'es'], primaryLanguage: 'fr' });

    expect(res.status).toBe(200);
    expect(res.body.data.translation.es).toBeNull();
    // only the languages the client listed are counted, and `es` never got a value
    const row = await prisma.translations.findFirst({ where: { api_key: key.key } });
    expect(row?.llm_tokens).toBe(encodeGPTTokenizer('Hello').length);
  });

  it('counts llm tokens for the languages it stored', async () => {
    const key = await createApiKey();
    await post(key.key, { key: 'Bonjour', languages: ['en'], primaryLanguage: 'fr' });

    const row = await prisma.translations.findFirst({ where: { api_key: key.key } });
    expect(row?.llm_tokens).toBeGreaterThan(0);
  });
});

describe('POST /translate — namespaces', () => {
  it('stores the row under the requested namespace', async () => {
    const key = await createApiKey();
    await post(key.key, { key: 'Payer', namespace: 'checkout', languages: ['en'], primaryLanguage: 'fr' });

    const row = await prisma.translations.findFirst({ where: { api_key: key.key } });
    expect(row?.namespace).toBe('checkout');
  });

  it('defaults an absent namespace to "default"', async () => {
    const key = await createApiKey();
    await post(key.key, { key: 'Bonjour', languages: ['en'], primaryLanguage: 'fr' });

    const row = await prisma.translations.findFirst({ where: { api_key: key.key } });
    expect(row?.namespace).toBe('default');
  });

  it('reuses an existing translation from another namespace instead of paying the AI again', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Payer', namespace: 'default', en: 'Pay', es: 'Pagar' });

    const res = await post(key.key, {
      key: 'Payer',
      namespace: 'checkout',
      languages: ['en', 'es'],
      primaryLanguage: 'fr',
    });

    expect(res.status).toBe(200);
    expect(res.body.data.translation.namespace).toBe('checkout');
    expect(res.body.data.translation.en).toBe('Pay');
    expect(translateWithAI).not.toHaveBeenCalled();
  });
});

describe('POST /translate — forceTemporary', () => {
  it('writes the supplied override verbatim without calling the AI', async () => {
    const key = await createApiKey();
    const res = await post(key.key, {
      key: 'Bonjour',
      languages: ['en'],
      primaryLanguage: 'fr',
      forceTemporary: { en: 'MY OWN TRANSLATION' },
    });

    expect(res.body.data.translation.en).toBe('MY OWN TRANSLATION');
    expect(translateWithAI).not.toHaveBeenCalled();
  });

  it('overrides one language while the AI still fills the others', async () => {
    const key = await createApiKey();
    const res = await post(key.key, {
      key: 'Bonjour',
      languages: ['en', 'es'],
      primaryLanguage: 'fr',
      forceTemporary: { en: 'MY OWN TRANSLATION' },
    });

    expect(res.body.data.translation.en).toBe('MY OWN TRANSLATION');
    expect(res.body.data.translation.es).toBe('ES:Bonjour');
    expect(translateWithAI.mock.calls[0][0].targetLanguages).toEqual(['es']);
  });
});

describe('POST /translate — UGC (originLanguage)', () => {
  it('translates the UGC into the primary language and keys the row by that', async () => {
    const key = await createApiKey();
    const res = await post(key.key, {
      key: 'Hola mundo',
      languages: ['en'],
      primaryLanguage: 'fr',
      originLanguage: 'es',
    });

    expect(res.status).toBe(200);
    // first call: es -> fr, to derive the row key
    expect(translateWithAI.mock.calls[0][0].sourceLanguage).toBe('es');
    expect(translateWithAI.mock.calls[0][0].targetLanguages).toEqual(['fr']);
    expect(res.body.data.translation.fr).toBe('FR:Hola mundo');
    // the origin cell keeps the raw UGC, never an AI translation
    expect(res.body.data.translation.es).toBe('Hola mundo');
    expect(res.body.data.translation.origin_language).toBe('es');
  });

  it('never asks the AI to translate back into the origin language', async () => {
    const key = await createApiKey();
    await post(key.key, {
      key: 'Hola mundo',
      languages: ['en', 'es'],
      primaryLanguage: 'fr',
      originLanguage: 'es',
    });

    const targets = translateWithAI.mock.calls.flatMap((c) => c[0].targetLanguages);
    expect(targets).not.toContain('es');
  });

  it('finds an already-seen UGC through its origin cell, without a second AI call', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, {
      fr: 'Bonjour le monde',
      es: 'Hola mundo',
      en: 'Hello world',
      origin_language: 'es',
    });

    const res = await post(key.key, {
      key: 'Hola mundo',
      languages: ['en'],
      primaryLanguage: 'fr',
      originLanguage: 'es',
    });

    expect(res.body.data.translation.fr).toBe('Bonjour le monde');
    expect(translateWithAI).not.toHaveBeenCalled();
  });

  it('500s when the origin cannot be translated into the primary language', async () => {
    const key = await createApiKey();
    translateWithAI.mockResolvedValueOnce({}); // AI returned nothing usable

    const res = await post(key.key, {
      key: 'Hola mundo',
      languages: ['en'],
      primaryLanguage: 'fr',
      originLanguage: 'es',
    });

    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/Could not translate from es to fr/);
  });

  it('treats originLanguage equal to the primary language as the regular flow', async () => {
    const key = await createApiKey();
    const res = await post(key.key, {
      key: 'Bonjour',
      languages: ['en'],
      primaryLanguage: 'fr',
      originLanguage: 'fr',
    });

    expect(res.body.data.translation.fr).toBe('Bonjour');
    expect(res.body.data.translation.origin_language).toBe('');
    expect(translateWithAI.mock.calls[0][0].sourceLanguage).toBe('fr');
  });

  it('adds a second origin language to a row already keyed by the same primary text', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, {
      fr: 'Bonjour le monde',
      es: 'Hola mundo',
      origin_language: 'es',
    });
    // an Italian UGC that translates to the same French text
    translateWithAI.mockResolvedValueOnce({ fr: 'Bonjour le monde' });

    const res = await post(key.key, {
      key: 'Ciao mondo',
      languages: ['en'],
      primaryLanguage: 'fr',
      originLanguage: 'it',
    });

    expect(res.body.data.translation.it).toBe('Ciao mondo');
    expect(res.body.data.translation.origin_language.split(',').sort()).toEqual(['es', 'it']);
  });
});
