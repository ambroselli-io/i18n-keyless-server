import { describe, it, expect, vi, afterEach } from 'vitest';
import request from 'supertest';
import prisma from '~/prisma';
import translateRouter from '~/controllers/translate';
import { makeApp } from './helpers/app';
import { createApiKey, createFrenchRow, auth } from './helpers/factories';

const app = () => makeApp('/translate', translateRouter);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /translate — ETag / If-None-Match', () => {
  it('sends an ETag and Cache-Control on the single-language dictionary', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const res = await request(app()).get('/translate/en').set(auth(key.key));

    expect(res.status).toBe(200);
    expect(res.headers['etag']).toMatch(/^W\//);
    expect(res.headers['cache-control']).toBe('private, max-age=60');
  });

  it('answers 304 with no body when If-None-Match matches', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const first = await request(app()).get('/translate/en').set(auth(key.key));
    const second = await request(app())
      .get('/translate/en')
      .set(auth(key.key))
      .set({ 'If-None-Match': first.headers['etag'] });

    expect(second.status).toBe(304);
    expect(second.body).toEqual({});
  });

  it('answers 200 with a new ETag after the namespace changed', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });
    const first = await request(app()).get('/translate/en').set(auth(key.key));

    await createFrenchRow(key.key, { fr: 'Au revoir', en: 'Goodbye' });
    const second = await request(app())
      .get('/translate/en')
      .set(auth(key.key))
      .set({ 'If-None-Match': first.headers['etag'] });

    expect(second.status).toBe(200);
    expect(second.headers['etag']).not.toBe(first.headers['etag']);
    expect(second.body.data.translations).toEqual({ Bonjour: 'Hello', 'Au revoir': 'Goodbye' });
  });

  it('varies the ETag by requested language and by wire dialect', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const en = await request(app()).get('/translate/en').set(auth(key.key));
    const es = await request(app()).get('/translate/es').set(auth(key.key));
    const v3 = await request(app()).get('/translate/en').set(auth(key.key)).set({ Version: '3.0.0' });

    expect(en.headers['etag']).not.toBe(es.headers['etag']);
    expect(en.headers['etag']).not.toBe(v3.headers['etag']);
  });

  it('sends an ETag on the all-languages dictionary too, and honors If-None-Match', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const first = await request(app()).get('/translate/').set(auth(key.key));
    expect(first.headers['etag']).toMatch(/^W\//);

    const second = await request(app())
      .get('/translate/')
      .set(auth(key.key))
      .set({ 'If-None-Match': first.headers['etag'] });
    expect(second.status).toBe(304);
  });
});

describe('GET /translate — in-memory dictionary cache', () => {
  it('serves an unchanged namespace from memory: the second GET reads no rows', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });

    const first = await request(app()).get('/translate/en').set(auth(key.key));
    expect(first.body.data.translations).toEqual({ Bonjour: 'Hello' });

    const spy = vi.spyOn(prisma.translations, 'findMany');
    const second = await request(app()).get('/translate/en').set(auth(key.key));

    expect(second.status).toBe(200);
    expect(second.body.data.translations).toEqual({ Bonjour: 'Hello' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('re-reads the rows when the namespace changed since the cached copy', async () => {
    const key = await createApiKey();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });
    await request(app()).get('/translate/en').set(auth(key.key));

    await createFrenchRow(key.key, { fr: 'Au revoir', en: 'Goodbye' });
    const res = await request(app()).get('/translate/en').set(auth(key.key));

    expect(res.body.data.translations).toEqual({ Bonjour: 'Hello', 'Au revoir': 'Goodbye' });
  });

  it('re-reads the rows after a deletion, even though the newest row is unchanged', async () => {
    const key = await createApiKey();
    // Create the row to delete FIRST, so the surviving row stays the newest (max updated_at
    // unchanged by the deletion) — the count part of the version must catch this.
    const toDelete = await createFrenchRow(key.key, { fr: 'Au revoir', en: 'Goodbye' });
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello' });
    const before = await request(app()).get('/translate/en').set(auth(key.key));
    expect(before.body.data.translations).toEqual({ Bonjour: 'Hello', 'Au revoir': 'Goodbye' });

    await prisma.translations.delete({ where: { id: toDelete.id } });
    const after = await request(app()).get('/translate/en').set(auth(key.key));

    expect(after.body.data.translations).toEqual({ Bonjour: 'Hello' });
  });
});
