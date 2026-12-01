import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import translateRouter from '~/controllers/translate';
import prisma from '~/prisma';
import { makeApp } from './helpers/app';
import { createApiKey, createFrenchRow, createEnglishRow, findRow, auth } from './helpers/factories';

const app = () => makeApp('/translate', translateRouter);

const postUsage = (key: string, body: Record<string, unknown>) =>
  request(app()).post('/translate/last-used-translations').set(auth(key)).send(body);

const lastUsed = async (apiKey: string, fr: string, namespace = 'default') =>
  (await findRow({ api_key: apiKey, source_text: fr, namespace }))?.last_used_at ?? null;

describe('POST /translate/last-used-translations', () => {
  it('400s when the primary language disagrees with the stored one', async () => {
    const key = await createApiKey({ primary_language: 'fr' });
    const res = await postUsage(key.key, { primaryLanguage: 'en', translationsUsage: {} });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid primary language/);
  });

  it('reports the stored primary language verbatim when it is not a language', async () => {
    const key = await createApiKey({ primary_language: 'klingon' });
    const res = await postUsage(key.key, { primaryLanguage: 'fr', translationsUsage: {} });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/expected klingon/);
  });

  it('200s on a legacy payload that carries no usage map at all', async () => {
    const key = await createApiKey();
    const res = await postUsage(key.key, { primaryLanguage: 'fr' });

    expect(res.status).toBe(200);
  });

  it('stamps last_used_at from the namespaced payload (clients >= 2.4.1)', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await postUsage(key.key, {
      primaryLanguage: 'fr',
      translationsUsageByNamespace: { default: { Bonjour: '2026-08-04' } },
    });

    expect(res.status).toBe(200);
    expect(await lastUsed(key.key, 'Bonjour')).toBe('2026-08-04');
  });

  it('accepts the legacy flat payload and treats it as the default namespace (clients < 2.4.1)', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await postUsage(key.key, {
      primaryLanguage: 'fr',
      translationsUsage: { Bonjour: '2026-08-04' },
    });

    expect(res.status).toBe(200);
    expect(await lastUsed(key.key, 'Bonjour')).toBe('2026-08-04');
  });

  it('splits a key__context entry onto the matching context row', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: '8 heures', context: 'time', en: '8 AM' });
    await createFrenchRow(key.key, { fr: '8 heures', context: 'duration', en: '8 hours' });

    await postUsage(key.key, {
      primaryLanguage: 'fr',
      translationsUsageByNamespace: { default: { '8 heures__time': '2026-08-04' } },
    });

    const timeRow = await prisma.translations.findFirst({
      where: { api_key: key.key, context: 'time' },
    });
    const durationRow = await prisma.translations.findFirst({
      where: { api_key: key.key, context: 'duration' },
    });
    expect(timeRow?.last_used_at).toBe('2026-08-04');
    expect(durationRow?.last_used_at).toBeNull();
  });

  it('stamps the row in the namespace it was reported under', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Payer', namespace: 'checkout', en: 'Pay' });
    await createFrenchRow(key.key, { fr: 'Payer', namespace: 'default', en: 'Pay' });

    await postUsage(key.key, {
      primaryLanguage: 'fr',
      translationsUsageByNamespace: { checkout: { Payer: '2026-08-04' } },
    });

    expect(await lastUsed(key.key, 'Payer', 'checkout')).toBe('2026-08-04');
    expect(await lastUsed(key.key, 'Payer', 'default')).toBeNull();
  });

  it('is a no-op for a key that does not exist, and still 200s', async () => {
    const key = await createApiKey();
    const res = await postUsage(key.key, {
      primaryLanguage: 'fr',
      translationsUsageByNamespace: { default: { 'Never seen': '2026-08-04' } },
    });

    expect(res.status).toBe(200);
  });

  it('never stamps a row belonging to another api key', async () => {
    const mine = await createApiKey();
    const theirs = await createApiKey();
    await createFrenchRow(theirs.key, { fr: 'Bonjour', en: 'Hello' });

    await postUsage(mine.key, {
      primaryLanguage: 'fr',
      translationsUsageByNamespace: { default: { Bonjour: '2026-08-04' } },
    });

    expect(await lastUsed(theirs.key, 'Bonjour')).toBeNull();
  });

  it('stamps several keys in one call', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });
    await createFrenchRow(key.key, { fr: 'Au revoir', en: 'Goodbye' });

    await postUsage(key.key, {
      primaryLanguage: 'fr',
      translationsUsageByNamespace: {
        default: { Bonjour: '2026-08-04', 'Au revoir': '2026-08-05' },
      },
    });

    expect(await lastUsed(key.key, 'Bonjour')).toBe('2026-08-04');
    expect(await lastUsed(key.key, 'Au revoir')).toBe('2026-08-05');
  });

  it('handles an English-primary project', async () => {
    const key = await createApiKey({ primary_language: 'en', supported_languages: 'fr' });
    await createEnglishRow(key.key, { en: 'Hello', fr: 'Bonjour' });

    const res = await postUsage(key.key, {
      primaryLanguage: 'en',
      translationsUsageByNamespace: { default: { Hello: '2026-08-04' } },
    });

    expect(res.status).toBe(200);
    const row = await prisma.translations.findFirst({ where: { api_key: key.key } });
    expect(row?.last_used_at).toBe('2026-08-04');
  });

  it('maps an empty-string namespace onto "default"', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    await postUsage(key.key, {
      primaryLanguage: 'fr',
      translationsUsageByNamespace: { '': { Bonjour: '2026-08-04' } },
    });

    expect(await lastUsed(key.key, 'Bonjour')).toBe('2026-08-04');
  });
});

describe('POST /translate/last-used-translations — resilience', () => {
  it('swallows a failure on one entry and still 200s for the rest', async () => {
    // An entry whose key does not exist is a no-op updateMany, not an error; the endpoint
    // must never fail a client because analytics could not be recorded.
    const key = await createApiKey({ primary_language: 'en', supported_languages: 'fr' });
    await createEnglishRow(key.key, { en: 'Hello', fr: 'Bonjour' });

    const res = await postUsage(key.key, {
      primaryLanguage: 'en',
      translationsUsageByNamespace: {
        default: { 'Does not exist': '2026-08-04', Hello: '2026-08-05' },
      },
    });

    expect(res.status).toBe(200);
    const row = await prisma.translations.findFirst({ where: { api_key: key.key } });
    expect(row?.last_used_at).toBe('2026-08-05');
  });

  it('skips an entry whose key is empty after the __context split', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await postUsage(key.key, {
      primaryLanguage: 'fr',
      translationsUsageByNamespace: { default: { __onlycontext: '2026-08-04' } },
    });

    expect(res.status).toBe(200);
    expect(await lastUsed(key.key, 'Bonjour')).toBeNull();
  });
});

describe('POST /translate/last-used-translations — UGC rows (originLanguage)', () => {
  it('stamps a UGC row reported by its raw origin-language text', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, {
      fr: 'Bonjour le monde',
      es: 'Hola mundo',
      en: 'Hello world',
      namespace: 'product-1',
      origin_language: 'es',
      last_used_at: '2026-01-01',
    });
    await createFrenchRow(key.key, { fr: 'Taille', en: 'Size', namespace: 'product-1', last_used_at: '2026-01-01' });

    const res = await postUsage(key.key, {
      primaryLanguage: 'fr',
      translationsUsageByNamespace: { 'product-1': { 'Hola mundo': '2026-08-04', Taille: '2026-08-04' } },
    });

    expect(res.status).toBe(200);
    expect(await lastUsed(key.key, 'Bonjour le monde', 'product-1')).toBe('2026-08-04');
    expect(await lastUsed(key.key, 'Taille', 'product-1')).toBe('2026-08-04');
  });

  it('matches the origin cell only on UGC rows of the same namespace and context', async () => {
    const key = await createApiKey();
    // A regular row whose Spanish cell holds the same text: not a UGC row, never stamped by it.
    await createFrenchRow(key.key, { fr: 'Salut', es: 'Hola', namespace: 'product-1', last_used_at: '2026-01-01' });
    await createFrenchRow(key.key, {
      fr: 'Bonjour',
      es: 'Hola',
      namespace: 'product-2',
      origin_language: 'es',
      last_used_at: '2026-01-01',
    });
    await createFrenchRow(key.key, {
      fr: 'Coucou',
      es: 'Hola',
      context: 'greeting',
      namespace: 'product-1',
      origin_language: 'es',
      last_used_at: '2026-01-01',
    });

    await postUsage(key.key, {
      primaryLanguage: 'fr',
      translationsUsageByNamespace: { 'product-1': { Hola: '2026-08-04' } },
    });

    expect(await lastUsed(key.key, 'Salut', 'product-1')).toBe('2026-01-01');
    expect(await lastUsed(key.key, 'Bonjour', 'product-2')).toBe('2026-01-01');
    expect(await lastUsed(key.key, 'Coucou', 'product-1')).toBe('2026-01-01');
  });
});

describe('POST /translate/last-used-translations — database failure', () => {
  it('swallows a write failure and still 200s (French primary)', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const spy = vi.spyOn(prisma.translations, 'updateMany').mockRejectedValueOnce(new Error('db down'));
    const res = await postUsage(key.key, {
      primaryLanguage: 'fr',
      translationsUsageByNamespace: { default: { Bonjour: '2026-08-04' } },
    });
    spy.mockRestore();

    expect(res.status).toBe(200);
  });

  it('swallows a write failure and still 200s (English primary)', async () => {
    const key = await createApiKey({ primary_language: 'en', supported_languages: 'fr' });
    await createEnglishRow(key.key, { en: 'Hello', fr: 'Bonjour' });

    const spy = vi.spyOn(prisma.translations, 'updateMany').mockRejectedValueOnce(new Error('db down'));
    const res = await postUsage(key.key, {
      primaryLanguage: 'en',
      translationsUsageByNamespace: { default: { Hello: '2026-08-04' } },
    });
    spy.mockRestore();

    expect(res.status).toBe(200);
  });
});
