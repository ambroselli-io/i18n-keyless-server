/**
 * Integration test for the documented customer-side proxy — the exact recipe published in
 * docs/docs/guides/proxy-mode.md ("Proxy through your backend"). KEEP THE TWO IN SYNC.
 *
 * The real translate router listens on an ephemeral port (the proxy reaches it with real
 * fetch, as a customer's server would), and the proxy app is exercised with supertest the
 * way a device fleet would call it.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import prisma from '~/prisma';
import translateRouter from '~/controllers/translate';
import { makeApp } from './helpers/app';
import { createApiKey, createFrenchRow } from './helpers/factories';

// ---- the upstream: the real API, on a real port, with traffic recording ----------------

const upstreamSeen: Array<{ ifNoneMatch: string | undefined; status: number }> = [];
let server: Server;
let API = '';

beforeAll(async () => {
  const recorder = express();
  recorder.use((req, res, next) => {
    res.on('finish', () =>
      upstreamSeen.push({
        ifNoneMatch: req.headers['if-none-match'] as string | undefined,
        status: res.statusCode,
      }),
    );
    next();
  });
  recorder.use(makeApp('/translate', translateRouter));
  await new Promise<void>((resolve) => {
    server = recorder.listen(0, () => resolve());
  });
  API = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server?.close();
});

// ---- the proxy: verbatim from docs/docs/guides/proxy-mode.md ---------------------------

function buildDocumentedProxy(KEY: string) {
  const app = express();
  app.use(express.json());

  // In-memory cache of dictionary payloads, revalidated upstream with If-None-Match.
  const cache = new Map<string, { etag: string; body: unknown }>();

  app.get('/i18n/translate/:lang', async (req, res) => {
    const url = `${API}/translate/${req.params.lang}${
      req.query.namespace ? `?namespace=${encodeURIComponent(String(req.query.namespace))}` : ''
    }`;
    const cached = cache.get(url);
    const upstream = await fetch(url, {
      headers: {
        Authorization: `Bearer ${KEY}`,
        Version: req.headers.version as string,
        ...(cached ? { 'If-None-Match': cached.etag } : {}),
      },
    });
    if (upstream.status === 304 && cached) return res.json(cached.body); // fresh from memory
    let body;
    try {
      body = await upstream.json();
    } catch {
      return res.status(502).json({ ok: false, error: 'upstream error', data: { translations: {} } });
    }
    const etag = upstream.headers.get('etag');
    if (upstream.ok && etag) cache.set(url, { etag, body });
    res.status(upstream.status).json(body);
  });

  for (const path of ['/i18n/translate', '/i18n/translate/last-used-translations']) {
    app.post(path, async (req, res) => {
      const upstream = await fetch(`${API}${path.replace('/i18n', '')}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${KEY}`,
          Version: req.headers.version as string,
        },
        body: JSON.stringify(req.body),
      });
      res.status(upstream.status).json(await upstream.json());
    });
  }

  return app;
}

// ---- what the docs promise --------------------------------------------------------------

describe('the documented proxy recipe, against the real API', () => {
  it('serves a dictionary identical to a direct read, without the device knowing the api key', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });
    const proxy = buildDocumentedProxy(key.key);

    // note: no Authorization from the "device"
    const viaProxy = await request(proxy).get('/i18n/translate/en');

    expect(viaProxy.status).toBe(200);
    expect(viaProxy.body.ok).toBe(true);
    expect(viaProxy.body.data.translations).toEqual({ Bonjour: 'Hello' });
  });

  it('revalidates with If-None-Match: the second read is a 304 upstream, served from proxy memory', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });
    const proxy = buildDocumentedProxy(key.key);

    await request(proxy).get('/i18n/translate/en');
    upstreamSeen.length = 0;
    const second = await request(proxy).get('/i18n/translate/en');

    expect(second.status).toBe(200);
    expect(second.body.data.translations).toEqual({ Bonjour: 'Hello' });
    expect(upstreamSeen).toHaveLength(1);
    expect(upstreamSeen[0].ifNoneMatch).toMatch(/^W\//); // the proxy replayed the ETag...
    expect(upstreamSeen[0].status).toBe(304); // ...and upstream answered without a body
  });

  it('picks up a change on the next revalidation', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });
    const proxy = buildDocumentedProxy(key.key);
    await request(proxy).get('/i18n/translate/en');

    await createFrenchRow(key.key, { fr: 'Au revoir', en: 'Goodbye' });
    const after = await request(proxy).get('/i18n/translate/en');

    expect(after.body.data.translations).toEqual({ Bonjour: 'Hello', 'Au revoir': 'Goodbye' });
  });

  it('forwards writes: POST /translate through the proxy creates the row upstream', async () => {
    const key = await createApiKey();
    const proxy = buildDocumentedProxy(key.key);

    const res = await request(proxy)
      .post('/i18n/translate')
      .send({
        key: 'Nouveau texte',
        languages: ['fr', 'en'],
        primaryLanguage: 'fr',
        forceTemporary: { en: 'Brand new text' },
      });

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    const row = await prisma.translations.findFirst({ where: { api_key: key.key } });
    expect(row?.source_text).toBe('Nouveau texte');
    expect(row?.t_en).toBe('Brand new text');
  });

  it('forwards usage analytics: POST last-used-translations stamps the row', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });
    const proxy = buildDocumentedProxy(key.key);

    const res = await request(proxy)
      .post('/i18n/translate/last-used-translations')
      .send({ primaryLanguage: 'fr', translationsUsageByNamespace: { default: { Bonjour: '2026-08-24' } } });

    expect(res.status).toBe(200);
    const row = await prisma.translations.findFirst({ where: { api_key: key.key } });
    expect(row?.last_used_at).toBe('2026-08-24');
  });
});
