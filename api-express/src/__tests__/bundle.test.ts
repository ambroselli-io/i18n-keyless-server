import { describe, it, expect } from 'vitest';
import request from 'supertest';
import translateRouter from '~/controllers/translate';
import { bundleFiles, bundleManifest, exportBundle } from '~/service/bundle';
import { makeApp } from './helpers/app';
import { createApiKey, createFrenchRow, auth } from './helpers/factories';

/**
 * `GET /translate/bundle` and the service behind it (`service/bundle.ts`): the precompiled
 * bundle a build commits. It must be byte-for-byte what `GET /translate/:lang` would answer
 * at runtime, per namespace, in the client's dialect, with a cursor the runtime delta fetch
 * accepts — otherwise a shipped bundle and a fetched dictionary drift apart.
 */

const app = () => makeApp('/translate', translateRouter);
const get = (key: string, path: string, version = '3.0.0') =>
  request(app()).get(path).set(auth(key)).set({ Version: version });

describe('GET /translate/bundle', () => {
  it('answers every namespace and every enabled language, in one call', async () => {
    const key = await createApiKey({ primary_language: 'fr', supported_languages: 'en,es' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello', es: 'Hola' });
    await createFrenchRow(key.key, { fr: 'Panier', en: 'Cart', es: null, namespace: 'checkout' });

    const res = await get(key.key, '/translate/bundle');

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const { data } = res.body;
    expect(data.primaryLanguage).toBe('fr');
    expect(data.languages).toEqual(['en', 'es', 'fr']);
    expect(Object.keys(data.namespaces)).toEqual(['default', 'checkout']);
    expect(data.namespaces.default.translations).toEqual({
      en: { Bonjour: 'Hello' },
      es: { Bonjour: 'Hola' },
      fr: { Bonjour: 'Bonjour' },
    });
    expect(data.namespaces.checkout.translations.es).toEqual({ Panier: '' });
    expect(data.namespaces.checkout.lastRefresh).toBe(data.exportedAt);
    expect(Number(data.exportedAt)).toBeGreaterThan(Date.now() - 5000);
  });

  it('is what the runtime dictionary would answer, per namespace and language', async () => {
    const key = await createApiKey({ primary_language: 'fr', supported_languages: 'en' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello', context: 'greeting' });
    await createFrenchRow(key.key, { fr: 'Salut', en: 'Hi', namespace: 'chat' });

    const bundle = (await get(key.key, '/translate/bundle')).body.data;
    for (const namespace of ['default', 'chat']) {
      const runtime = await get(key.key, `/translate/en?namespace=${namespace}`);
      expect(bundle.namespaces[namespace].translations.en).toEqual(runtime.body.data.translations);
    }
  });

  it('carries a cursor the delta fetch accepts as fresh', async () => {
    const key = await createApiKey({ primary_language: 'fr', supported_languages: 'en' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const bundle = (await get(key.key, '/translate/bundle')).body.data;
    // The runtime cursor check keeps a 10-minute buffer against client/server races, so a
    // cursor minted right after a change is only "fresh" once that buffer has passed.
    const cursor = Number(bundle.namespaces.default.lastRefresh) + 11 * 60 * 1000;
    const delta = await get(key.key, `/translate/en?last_refresh=${cursor}`);

    expect(delta.status).toBe(200);
    expect(delta.body.data.translations).toEqual({});
  });

  it('filters on ?namespace=, a list, with no dialect mapping', async () => {
    const key = await createApiKey({ primary_language: 'fr', supported_languages: 'en' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });
    await createFrenchRow(key.key, { fr: 'Panier', en: 'Cart', namespace: 'checkout' });
    await createFrenchRow(key.key, { fr: 'Chine', en: 'China', namespace: 'cn' });

    const res = await get(key.key, '/translate/bundle?namespace=checkout,cn');

    expect(Object.keys(res.body.data.namespaces)).toEqual(['checkout', 'cn']);
  });

  it('speaks the dialect of the Version header', async () => {
    const key = await createApiKey({ primary_language: 'fr', supported_languages: 'zh-Hans' });
    await createFrenchRow(key.key, { fr: 'Bonjour', cn: '你好' });

    const v3 = await get(key.key, '/translate/bundle');
    const v2 = await get(key.key, '/translate/bundle', '2.6.2');

    expect(Object.keys(v3.body.data.namespaces.default.translations).sort()).toEqual(['fr', 'zh-Hans']);
    expect(Object.keys(v2.body.data.namespaces.default.translations).sort()).toEqual(['cn', 'fr']);
  });

  it('also keys a UGC row by its raw origin text', async () => {
    const key = await createApiKey({ primary_language: 'fr', supported_languages: 'en,es' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello', es: 'Hola', origin_language: 'es' });

    const res = await get(key.key, '/translate/bundle');

    expect(res.body.data.namespaces.default.translations.en).toEqual({ Bonjour: 'Hello', Hola: 'Hello' });
  });

  it('400s a project with no primary language', async () => {
    const key = await createApiKey({ primary_language: null });

    const res = await get(key.key, '/translate/bundle');

    expect(res.status).toBe(400);
    expect(res.body.ok).toBe(false);
  });

  it('401s without a bearer key', async () => {
    const res = await request(app()).get('/translate/bundle').set({ Version: '3.0.0' });
    expect(res.status).toBe(401);
  });
});

describe('bundleFiles', () => {
  it('lays the bundle out as manifest.json plus one <namespace>/<lang>.json per dictionary', async () => {
    const key = await createApiKey({ primary_language: 'fr', supported_languages: 'en' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });
    await createFrenchRow(key.key, { fr: 'Panier', en: 'Cart', namespace: 'checkout' });

    const result = await exportBundle(key, 'v3');
    if (!result.ok) throw new Error(result.error);
    const files = bundleFiles(result.bundle);

    expect(Object.keys(files).sort()).toEqual(
      ['manifest.json', 'default/en.json', 'default/fr.json', 'checkout/en.json', 'checkout/fr.json'].sort(),
    );
    expect(files['checkout/en.json']).toEqual({ Panier: 'Cart' });
    expect(files['manifest.json']).toEqual(bundleManifest(result.bundle));
    expect(bundleManifest(result.bundle).namespaces.checkout).toEqual({
      lastRefresh: result.bundle.exportedAt,
      languages: ['en', 'fr'],
    });
  });
});
