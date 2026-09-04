import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import type express from 'express';
import { withBearerToken } from '~/middlewares/withBearerToken';
import translateRouter from '~/controllers/translate';
import prisma from '~/prisma';
import { flushUsage } from '~/middlewares/user-count';
import { makeApp } from './helpers/app';
import { createApiKey, auth } from './helpers/factories';

const app = () => makeApp('/translate', translateRouter);

describe('withBearerToken', () => {
  it('rejects a request with no Authorization header', async () => {
    const res = await request(app()).get('/translate/en');
    expect(res.status).toBe(401);
    expect(res.body.ok).not.toBe(true);
  });

  it('rejects an api key that does not exist', async () => {
    const res = await request(app()).get('/translate/en').set(auth('nope-not-a-key'));
    expect(res.status).toBe(401);
    expect(res.body.ok).not.toBe(true);
  });

  it('rejects an api key that was never activated', async () => {
    const key = await createApiKey({ activated_at: null });
    const res = await request(app()).get('/translate/en').set(auth(key.key));
    expect(res.status).toBe(401);
    expect(res.body.ok).not.toBe(true);
  });

  it('rejects an api key that was deactivated', async () => {
    const key = await createApiKey({ deactivated_at: new Date() });
    const res = await request(app()).get('/translate/en').set(auth(key.key));
    expect(res.status).toBe(401);
    expect(res.body.ok).not.toBe(true);
  });

  it('accepts an activated api key', async () => {
    const key = await createApiKey();
    const res = await request(app()).get('/translate/en').set(auth(key.key));
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  // Regression guard for a fixed defect: `split(' ')[1]` is undefined when the header
  // carries no space. That undefined used to reach Prisma, which rejected; the middleware
  // was not wrapped, so express never responded and the client hung until its own timeout.
  it('401s cleanly when Authorization has no "Bearer " prefix', async () => {
    const key = await createApiKey();
    const res = await request(app()).get('/translate/en').set({ Authorization: key.key });
    expect(res.status).toBe(401);
  });

  it('never leaves a request without a response, whatever the header', async () => {
    for (const header of ['', 'Bearer', 'Bearer ', 'JWT abc', 'Basic Zm9v']) {
      const res = await request(app()).get('/translate/en').set({ Authorization: header });
      expect(res.status, `header: "${header}"`).toBe(401);
    }
  });
});

describe('the demo key', () => {
  it('is rejected when the Origin is not an allowed sandbox', async () => {
    await createApiKey({ key: 'demo-i18nkeyless' });
    const res = await request(app())
      .get('/translate/en')
      .set(auth('demo-i18nkeyless'))
      .set({ Origin: 'https://evil.example.com' });
    expect(res.status).toBe(401);
  });

  it('401s when the demo key is used with no Origin header at all', async () => {
    await createApiKey({ key: 'demo-i18nkeyless' });
    const res = await request(app()).get('/translate/en').set(auth('demo-i18nkeyless'));
    expect(res.status).toBe(401);
  });

  it('is accepted from an allowed webcontainer origin', async () => {
    await createApiKey({ key: 'demo-i18nkeyless' });
    const res = await request(app())
      .get('/translate/en')
      .set(auth('demo-i18nkeyless'))
      .set({ Origin: 'https://foo.local.webcontainer.io' });
    expect(res.status).toBe(200);
  });
});

describe('userCount', () => {
  it('counts a device that sends no id under one shared row, never a new one per request', async () => {
    const key = await createApiKey();
    // This used to mint a fresh nanoid per request, and the POST routes never echoed it
    // back — which is how one project reported 5,517 MAU for under 500 real users.
    await request(app()).get('/translate/en').set(auth(key.key));
    await request(app()).get('/translate/en').set(auth(key.key));
    await request(app()).get('/translate/en').set(auth(key.key));
    await flushUsage();

    const usage = await prisma.usage.findMany({ where: { translations_api_key: key.key } });
    expect(usage).toHaveLength(1);
    expect(usage[0].unique_id).toBe(`anon_${key.key}`);
    expect(usage[0].translations_req).toBe(3);
  });

  it('counts a server by its connection, not by any id it sends', async () => {
    const key = await createApiKey();
    // A server's own id would be wrong either way: fresh per boot inflates the count,
    // pinned across a fleet collapses it. So whatever it sends is ignored.
    for (const sdk of [
      'node',
      'react-server',
      'laravel',
      'rails',
      'python',
      'go',
      'swift-server',
      'kotlin-server',
    ]) {
      await request(app())
        .get('/translate/en')
        .set(auth(key.key))
        .set({ sdk, unique_id: `pinned-${sdk}` });
      await request(app()).get('/translate/en').set(auth(key.key)).set({ sdk });
    }
    await flushUsage();

    const usage = await prisma.usage.findMany({ where: { translations_api_key: key.key } });
    // One source address, one API key: one user, whatever the header claimed.
    expect(usage).toHaveLength(1);
    expect(usage[0].unique_id).toMatch(/^srv_/);
    expect(usage[0].translations_req).toBe(16);
  });

  it('keeps a device and a server from the same address apart', async () => {
    const key = await createApiKey();
    await request(app()).get('/translate/en').set(auth(key.key)).set({ unique_id: 'deviceIdABCDEF12' });
    await request(app()).get('/translate/en').set(auth(key.key)).set({ sdk: 'node' });
    await flushUsage();

    const usage = await prisma.usage.findMany({ where: { translations_api_key: key.key } });
    expect(usage).toHaveLength(2);
  });

  it('treats a request with no sdk header as a device', async () => {
    const key = await createApiKey();
    const res = await request(app())
      .get('/translate/en')
      .set(auth(key.key))
      .set({ unique_id: 'deviceIdABCDEF12' });
    await flushUsage();

    expect(res.body.data.uniqueId).toBe('deviceIdABCDEF12');
    const usage = await prisma.usage.findMany({ where: { translations_api_key: key.key } });
    expect(usage[0].unique_id).toBe('deviceIdABCDEF12');
  });

  it('reuses the unique_id the client sends back', async () => {
    const key = await createApiKey();
    const id = 'deviceIdABCDEF12';
    const first = await request(app()).get('/translate/en').set(auth(key.key)).set({ unique_id: id });
    expect(first.body.data.uniqueId).toBe(id);
    const second = await request(app()).get('/translate/en').set(auth(key.key)).set({ unique_id: id });
    expect(second.body.data.uniqueId).toBe(id);
    await flushUsage();
    const usage = await prisma.usage.findMany({ where: { translations_api_key: key.key } });
    expect(usage).toHaveLength(1);
  });
});

describe('userCount — resilience', () => {
  it('still serves the request when the client sends an unknown unique_id', async () => {
    const key = await createApiKey();
    const res = await request(app())
      .get('/translate/en')
      .set(auth(key.key))
      .set({ unique_id: 'never-issued-by-us' });

    // An unknown unique_id is simply counted under a fresh row at flush time — analytics
    // must never break translation.
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it('counts translate and translations routes on the same usage row', async () => {
    const key = await createApiKey();
    const id = 'deviceIdABCDEF12';
    await request(app()).get('/translate/en').set(auth(key.key)).set({ unique_id: id });

    await request(app()).get('/translate/').set(auth(key.key)).set({ unique_id: id });
    await flushUsage();

    const usage = await prisma.usage.findFirst({ where: { unique_id: id } });
    expect(usage?.translations_req).toBeGreaterThanOrEqual(1);
  });
});
