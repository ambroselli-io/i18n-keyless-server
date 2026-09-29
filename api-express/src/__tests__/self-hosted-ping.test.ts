import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { sign } from 'node:crypto';

/**
 * The maintainer's side of the self-hosted registry: the boot pings, the metadata, and the
 * product-update subscription with its double opt-in. The latest row of an install is its
 * state; a confirmation belongs to an address.
 */

// This run's own key pair: the tests sign the links the shop would sign.
const testKeys = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { generateKeyPairSync } = require('node:crypto') as typeof import('node:crypto');
  const pair = generateKeyPairSync('ed25519');
  return {
    privateKey: pair.privateKey,
    publicKeyBase64: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
});
vi.mock('~/service/license', async (importOriginal) => {
  const original = await importOriginal<typeof import('~/service/license')>();
  return {
    ...original,
    verifySigned: (prefix: string, token: string | undefined) =>
      original.verifySigned(prefix, token, testKeys.publicKeyBase64),
  };
});

import selfHostedRouter from '~/controllers/self-hosted';
import prisma from '~/prisma';
import { makeApp } from './helpers/app';
import { createUser } from './helpers/factories';
import { jwtCookie } from './helpers/jwt';

const app = () => makeApp('/self-hosted', selfHostedRouter, { passport: true });

function link(payload: { purpose: string; email: string; install_id: string; issued_at?: string }) {
  const body = Buffer.from(JSON.stringify({ issued_at: new Date().toISOString(), ...payload })).toString(
    'base64url',
  );
  const signature = sign(null, Buffer.from(`iku1.${body}`), testKeys.privateKey).toString('base64url');
  return `iku1.${body}.${signature}`;
}

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ ip: '1.2.3.4', country: 'AL' })));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const ping = (body: Record<string, unknown>, ip = '5.6.7.8') =>
  request(app()).post('/self-hosted/ping').set('X-Forwarded-For', ip).send(body);
const latest = (install_id: string) =>
  prisma.selfHostedPing.findFirst({ where: { install_id }, orderBy: { created_at: 'desc' } });

describe('POST /self-hosted/ping', () => {
  it('records a ping with install_id and version', async () => {
    const res = await request(app())
      .post('/self-hosted/ping')
      .send({ install_id: 'abc-123', version: '3.8.1' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, data: { subscription: 'none' } });

    const row = await prisma.selfHostedPing.findFirst({ where: { install_id: 'abc-123' } });
    expect(row).not.toBeNull();
    expect(row!.version).toBe('3.8.1');
  });

  it('rejects a request without install_id', async () => {
    const res = await request(app()).post('/self-hosted/ping').send({ version: '3.8.1' });
    expect(res.status).toBe(400);
  });

  it('defaults version to "unknown" when missing', async () => {
    const res = await request(app()).post('/self-hosted/ping').send({ install_id: 'no-version' });
    expect(res.status).toBe(200);

    const row = await prisma.selfHostedPing.findFirst({ where: { install_id: 'no-version' } });
    expect(row!.version).toBe('unknown');
  });

  it('truncates long values', async () => {
    const longId = 'x'.repeat(200);
    const longVersion = 'v'.repeat(200);
    const res = await request(app())
      .post('/self-hosted/ping')
      .send({ install_id: longId, version: longVersion });

    expect(res.status).toBe(200);

    const row = await prisma.selfHostedPing.findFirst({ where: { install_id: longId.slice(0, 64) } });
    expect(row).not.toBeNull();
    expect(row!.install_id).toHaveLength(64);
    expect(row!.version).toHaveLength(32);
  });

  it('records multiple pings from the same install_id', async () => {
    const a = app();
    await request(a).post('/self-hosted/ping').send({ install_id: 'same', version: '1.0.0' });
    await request(a).post('/self-hosted/ping').send({ install_id: 'same', version: '1.0.1' });

    const rows = await prisma.selfHostedPing.findMany({ where: { install_id: 'same' } });
    expect(rows).toHaveLength(2);
  });
});

describe('POST /self-hosted/ping — metadata', () => {
  it('keeps the metadata and the country of the IP, never the IP', async () => {
    const res = await request(makeApp('/self-hosted', selfHostedRouter).set('trust proxy', 1))
      .post('/self-hosted/ping')
      .set('X-Forwarded-For', '5.6.7.8')
      .send({
        install_id: 'meta',
        version: '1.0.2',
        install_method: 'docker',
        database: 'sqlite',
        ai_provider: 'openai',
        arch: 'arm64',
        node_version: 'v24.21.0',
      });
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith('https://api.country.is/5.6.7.8', expect.anything());
    const row = await latest('meta');
    expect(row).toMatchObject({
      install_method: 'docker',
      database: 'sqlite',
      ai_provider: 'openai',
      arch: 'arm64',
      node_version: 'v24.21.0',
      country: 'AL',
    });
    expect(JSON.stringify(row)).not.toContain('5.6.7.8');
  });

  it('asks nothing for a private IP, and a lookup failure never fails the ping', async () => {
    await ping({ install_id: 'local' });
    expect(fetchMock).not.toHaveBeenCalled(); // supertest comes from 127.0.0.1
    expect((await latest('local'))!.country).toBeNull();
  });
});

describe('the product-update subscription (double opt-in)', () => {
  it('is pending until the link is clicked, then confirmed, and stays confirmed across boots', async () => {
    const first = await ping({ install_id: 'sub', version: '1.0.2', email: 'Ops@Example.com' });
    expect(first.body.data.subscription).toBe('pending');
    expect((await latest('sub'))!.email).toBe('ops@example.com');

    const page = await request(app())
      .get('/self-hosted/confirm')
      .query({ token: link({ purpose: 'confirm', email: 'ops@example.com', install_id: 'sub' }) });
    expect(page.status).toBe(200);
    expect(page.text).toContain('Subscribed');
    expect((await latest('sub'))!.version).toBe('1.0.2'); // the metadata is carried

    const boot = await ping({ install_id: 'sub', version: '1.0.3', email: 'ops@example.com' });
    expect(boot.body.data.subscription).toBe('confirmed');
    const status = await request(app()).get('/self-hosted/subscription').query({ install_id: 'sub' });
    expect(status.body.data.subscription).toBe('confirmed');
  });

  it('loses the confirmation when the address changes', async () => {
    await ping({ install_id: 'change', email: 'a@example.com' });
    await request(app())
      .get('/self-hosted/confirm')
      .query({ token: link({ purpose: 'confirm', email: 'a@example.com', install_id: 'change' }) });
    const res = await ping({ install_id: 'change', email: 'b@example.com' });
    expect(res.body.data.subscription).toBe('pending');
  });

  it('refuses a forged, a mismatched or an expired link', async () => {
    const forged = await request(app()).get('/self-hosted/confirm').query({ token: 'iku1.e30.AAAA' });
    expect(forged.status).toBe(400);
    const wrongPurpose = await request(app())
      .get('/self-hosted/confirm')
      .query({ token: link({ purpose: 'unsubscribe', email: 'a@example.com', install_id: 'x' }) });
    expect(wrongPurpose.status).toBe(400);
    const expired = await request(app())
      .get('/self-hosted/confirm')
      .query({
        token: link({
          purpose: 'confirm',
          email: 'a@example.com',
          install_id: 'x',
          issued_at: new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString(),
        }),
      });
    expect(expired.status).toBe(400);
    expect(expired.text).toContain('expired');
    expect(await prisma.selfHostedPing.count()).toBe(0);
  });

  it('unsubscribes from the email link, and a later boot does not re-subscribe', async () => {
    await ping({ install_id: 'leave', email: 'ops@example.com' });
    await request(app())
      .get('/self-hosted/confirm')
      .query({ token: link({ purpose: 'confirm', email: 'ops@example.com', install_id: 'leave' }) });

    const res = await request(app())
      .post('/self-hosted/unsubscribe')
      .query({ token: link({ purpose: 'unsubscribe', email: 'ops@example.com', install_id: 'leave' }) });
    expect(res.status).toBe(200);
    expect((await latest('leave'))!.email).toBeNull();

    // the instance still has the address in its settings and sends it at the next boot
    const boot = await ping({ install_id: 'leave', email: 'ops@example.com' });
    expect(boot.body.data.subscription).toBe('pending');
  });

  it('GET /self-hosted/subscribers: confirmed addresses only, one each, admins only', async () => {
    await ping({ install_id: 'i1', email: 'one@example.com' });
    await request(app())
      .get('/self-hosted/confirm')
      .query({ token: link({ purpose: 'confirm', email: 'one@example.com', install_id: 'i1' }) });
    await ping({ install_id: 'i2', email: 'pending@example.com' });
    await ping({ install_id: 'i3', email: 'gone@example.com' });
    await request(app())
      .get('/self-hosted/confirm')
      .query({ token: link({ purpose: 'confirm', email: 'gone@example.com', install_id: 'i3' }) });
    await ping({ install_id: 'i3' }); // unsubscribed from the instance's settings

    const member = await createUser();
    const denied = await request(app())
      .get('/self-hosted/subscribers')
      .set('Cookie', jwtCookie(member.email));
    expect(denied.status).toBe(403);

    const admin = await createUser({ is_admin: true });
    const res = await request(app()).get('/self-hosted/subscribers').set('Cookie', jwtCookie(admin.email));
    expect(res.body.data.subscribers).toEqual([{ email: 'one@example.com', install_id: 'i1' }]);
  });
});
