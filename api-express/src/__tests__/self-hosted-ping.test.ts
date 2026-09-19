import { describe, it, expect } from 'vitest';
import request from 'supertest';

import selfHostedRouter from '~/controllers/self-hosted';
import prisma from '~/prisma';
import { makeApp } from './helpers/app';

const app = () => makeApp('/self-hosted', selfHostedRouter);

describe('POST /self-hosted/ping', () => {
  it('records a ping with install_id and version', async () => {
    const res = await request(app())
      .post('/self-hosted/ping')
      .send({ install_id: 'abc-123', version: '3.8.1' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });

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
