import { describe, it, expect } from 'vitest';
import request from 'supertest';

import instanceRouter from '~/controllers/instance';
import userRouter from '~/controllers/user';
import projectRouter from '~/controllers/project';
import prisma from '~/prisma';
import { APP_URL } from '~/config';
import { verifyLicense } from '~/service/license';
import { makeApp } from './helpers/app';
import { createApiKey, createUser, linkUserToProject } from './helpers/factories';
import { jwtCookie } from './helpers/jwt';

/**
 * One instance, many users, one rule: admins create projects. The first account of an
 * empty instance is the admin; the shop is the admin of the vendor's instance and creates
 * its customers' projects through the very routes below.
 */
const users = () => makeApp('/user', userRouter, { passport: true });
const projects = () => makeApp('/project', projectRouter, { passport: true });

describe('GET /instance', () => {
  it('says whether the first account still has to be created', async () => {
    const app = makeApp('/instance', instanceRouter);
    expect((await request(app).get('/instance')).body.data.needs_setup).toBe(true);
    await createUser();
    expect((await request(app).get('/instance')).body.data.needs_setup).toBe(false);
  });

  it('counts the projects against the free edition, so the dashboard can explain itself', async () => {
    const app = makeApp('/instance', instanceRouter);
    const empty = (await request(app).get('/instance')).body.data;
    expect(empty.project_count).toBe(0);
    expect(empty.free_project_limit).toBe(1);

    await createApiKey({});
    expect((await request(app).get('/instance')).body.data.project_count).toBe(1);
  });
});

describe('POST /user/setup', () => {
  it('creates the first account as admin, signed in, and only once', async () => {
    const res = await request(users())
      .post('/user/setup')
      .send({ email: 'owner@example.com', password: 'pw' });
    expect(res.status).toBe(200);
    expect(res.body.data.user.is_admin).toBe(true);
    expect(res.headers['set-cookie']?.[0]).toContain('i18nkeyless_express_jwt=');
    expect(await prisma.password.count({ where: { email: 'owner@example.com' } })).toBe(1);

    const again = await request(users())
      .post('/user/setup')
      .send({ email: 'other@example.com', password: 'pw' });
    expect(again.status).toBe(400);
    expect(await prisma.user.count()).toBe(1);
  });

  it('400s on a missing field', async () => {
    expect((await request(users()).post('/user/setup').send({ email: 'x@y.z' })).status).toBe(400);
    expect(await prisma.user.count()).toBe(0);
  });
});

describe('PUT /user/admin', () => {
  it('lets an admin promote and demote, never themselves', async () => {
    const admin = await createUser({ is_admin: true });
    const other = await createUser();
    const promote = await request(users())
      .put('/user/admin')
      .set('Cookie', jwtCookie(admin.email))
      .send({ email: other.email, is_admin: true });
    expect(promote.status).toBe(200);
    expect((await prisma.user.findUnique({ where: { email: other.email } }))?.is_admin).toBe(true);

    const self = await request(users())
      .put('/user/admin')
      .set('Cookie', jwtCookie(admin.email))
      .send({ email: admin.email, is_admin: false });
    expect(self.status).toBe(400);

    const denied = await request(users())
      .put('/user/admin')
      .set('Cookie', jwtCookie((await createUser()).email))
      .send({ email: other.email, is_admin: false });
    expect(denied.status).toBe(403);
  });
});

describe('POST /project', () => {
  it('is admins only', async () => {
    const user = await createUser();
    const res = await request(projects())
      .post('/project')
      .set('Cookie', jwtCookie(user.email))
      .send({ app_name: 'x' });
    expect(res.status).toBe(403);
    expect(await prisma.translationsApiKeys.count()).toBe(0);
  });

  it('creates a live project for the admin, no invitation needed', async () => {
    const admin = await createUser({ is_admin: true });
    await prisma.password.create({ data: { email: admin.email, password: 'hashed' } });
    const res = await request(projects())
      .post('/project')
      .set('Cookie', jwtCookie(admin.email))
      .send({ app_name: 'My App' });
    expect(res.status).toBe(200);
    const { project, invitation } = res.body.data;
    expect(project.app_name).toBe('My App');
    expect(project.email).toBe(admin.email);
    expect(project.activated_at).toBeTruthy();
    expect(invitation).toBeNull();
    expect(
      await prisma.userProjects.count({ where: { email: admin.email, translations_api_key: project.key } }),
    ).toBe(1);
  });

  it('creates a project for someone else and returns their invitation', async () => {
    const admin = await createUser({ is_admin: true });
    const res = await request(projects())
      .post('/project')
      .set('Cookie', jwtCookie(admin.email))
      .send({ app_name: 'Customer App', owner_email: 'customer@example.com' });
    expect(res.status).toBe(200);
    const { project, invitation } = res.body.data;
    expect(project.email).toBe('customer@example.com');
    const customer = await prisma.user.findUnique({ where: { email: 'customer@example.com' } });
    expect(customer?.is_admin).toBe(false);
    expect(invitation).toEqual({
      email: 'customer@example.com',
      url: `${APP_URL}/login?token=${encodeURIComponent(customer!.new_user_token!)}`,
      message: expect.stringContaining('Customer App'),
    });
    // The customer is a member; the admin is not.
    const members = await prisma.userProjects.findMany({ where: { translations_api_key: project.key } });
    expect(members.map((m) => m.email)).toEqual(['customer@example.com']);
  });

  it('records where the subscription is managed, when the creator bills for the project', async () => {
    const admin = await createUser({ is_admin: true });
    const res = await request(projects()).post('/project').set('Cookie', jwtCookie(admin.email)).send({
      app_name: 'Paid App',
      owner_email: 'buyer@example.com',
      billing_url: 'https://shop.test/api/billing/t',
    });
    expect(res.status).toBe(200);
    expect(res.body.data.project.billing_url).toBe('https://shop.test/api/billing/t');

    const plain = await request(projects())
      .post('/project')
      .set('Cookie', jwtCookie(admin.email))
      .send({ app_name: 'Own App' });
    expect(plain.body.data.project.billing_url).toBeNull();

    const bad = await request(projects())
      .post('/project')
      .set('Cookie', jwtCookie(admin.email))
      .send({ app_name: 'Bad', billing_url: 'javascript:alert(1)' });
    expect(bad.status).toBe(400);
  });

  it('400s without an app_name', async () => {
    const admin = await createUser({ is_admin: true });
    const res = await request(projects()).post('/project').set('Cookie', jwtCookie(admin.email)).send({});
    expect(res.status).toBe(400);
  });
});

describe('PUT /project/status', () => {
  it('pauses and resumes a project, admins only', async () => {
    const admin = await createUser({ is_admin: true });
    const key = await createApiKey();

    const pause = await request(projects())
      .put('/project/status')
      .set('Cookie', jwtCookie(admin.email))
      .set('Authorization', `Bearer ${key.key}`)
      .send({ active: false });
    expect(pause.status).toBe(200);
    expect(
      (await prisma.translationsApiKeys.findUnique({ where: { key: key.key } }))?.deactivated_at,
    ).toBeTruthy();

    const resume = await request(projects())
      .put('/project/status')
      .set('Cookie', jwtCookie(admin.email))
      .set('Authorization', `Bearer ${key.key}`)
      .send({ active: true });
    expect(resume.status).toBe(200);
    const row = await prisma.translationsApiKeys.findUnique({ where: { key: key.key } });
    expect(row?.deactivated_at).toBeNull();
    expect(row?.activated_at).toBeTruthy();

    const owner = await createUser();
    await linkUserToProject(owner.email, key.key);
    const denied = await request(projects())
      .put('/project/status')
      .set('Cookie', jwtCookie(owner.email))
      .set('Authorization', `Bearer ${key.key}`)
      .send({ active: false });
    expect(denied.status).toBe(403);

    const unknown = await request(projects())
      .put('/project/status')
      .set('Cookie', jwtCookie(admin.email))
      .set('Authorization', 'Bearer nope')
      .send({ active: false });
    expect(unknown.status).toBe(404);
  });
});

describe('the licence', () => {
  it('rejects anything not signed by the shop', () => {
    expect(verifyLicense(undefined)).toEqual({ ok: false, error: 'No licence key' });
    expect(verifyLicense('nope')).toEqual({ ok: false, error: 'Malformed licence key' });
    const forged = `ik1.${Buffer.from(JSON.stringify({ id: 'x', email: 'a@b.c' })).toString(
      'base64url',
    )}.${Buffer.from('sig').toString('base64url')}`;
    expect(verifyLicense(forged)).toEqual({ ok: false, error: 'Invalid licence signature' });
  });

  it('accepts a licence signed with the matching private key', () => {
    // The dev licence in .env is signed by the shop's key; the public half is in the code.
    const key = process.env.LICENSE_KEY_FOR_TEST;
    if (!key) return;
    expect(verifyLicense(key).ok).toBe(true);
  });
});
