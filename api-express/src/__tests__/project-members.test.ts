import { describe, it, expect } from 'vitest';
import request from 'supertest';

import projectRouter from '~/controllers/project';
import prisma from '~/prisma';
import { makeApp } from './helpers/app';
import {
  createApiKey,
  createFrenchRow,
  createEnglishRow,
  createUser,
  linkUserToProject,
  auth,
} from './helpers/factories';
import { jwtCookie } from './helpers/jwt';

const app = () => makeApp('/project', projectRouter, { passport: true });
const today = () => new Date().toISOString().slice(0, 10);

async function projectFor(overrides: Parameters<typeof createApiKey>[0] = {}) {
  const key = await createApiKey(overrides);
  const user = await createUser();
  await linkUserToProject(user.email, key.key);
  return { key, user };
}

/**
 * A project whose OWNER is the returned user. add-user / remove-user authorise on
 * `req.user.email === apiKeyInfos.email` — the owner email on the api key row — not on
 * UserProjects membership, so a plain member cannot manage the team.
 */
async function ownedProject() {
  const user = await createUser();
  const key = await createApiKey({ email: user.email });
  await linkUserToProject(user.email, key.key);
  return { key, user };
}

const asUser = (req: request.Test, apiKey: string, email: string) =>
  req.set(auth(apiKey)).set('Cookie', jwtCookie(email));

describe('GET /project — the dashboard project list', () => {
  it('rejects an unauthenticated request', async () => {
    const res = await request(app()).get('/project/');
    expect(res.status).toBe(401);
  });

  it('lists only the projects the user is linked to', async () => {
    const { key, user } = await projectFor();
    await createApiKey(); // someone else's, unlinked

    const res = await request(app()).get('/project/').set('Cookie', jwtCookie(user.email));

    expect(res.status).toBe(200);
    expect(res.body.data.projects).toHaveLength(1);
    expect(res.body.data.projects[0].key).toBe(key.key);
  });

  it('omits projects whose api key was never activated', async () => {
    const key = await createApiKey({ activated_at: null });
    const user = await createUser();
    await linkUserToProject(user.email, key.key);

    const res = await request(app()).get('/project/').set('Cookie', jwtCookie(user.email));

    expect(res.body.data.projects).toHaveLength(0);
  });

  it('returns an empty list for a user with no projects', async () => {
    const user = await createUser();
    const res = await request(app()).get('/project/').set('Cookie', jwtCookie(user.email));
    expect(res.status).toBe(200);
    expect(res.body.data.projects).toHaveLength(0);
  });

  it('recomputes translation counts from rows used in the last 30 days', async () => {
    const { key, user } = await projectFor();
    await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello', last_used_at: today() });

    const res = await request(app()).get('/project/').set('Cookie', jwtCookie(user.email));

    expect(res.body.data.projects[0]).toHaveProperty('number_of_translations');
  });

  it('recomputes an English-primary project from the English table', async () => {
    const { key, user } = await projectFor({ primary_language: 'en', supported_languages: 'fr' });
    await createEnglishRow(key.key, { en: 'Hello', fr: 'Bonjour', last_used_at: today() });

    const res = await request(app()).get('/project/').set('Cookie', jwtCookie(user.email));

    expect(res.status).toBe(200);
    expect(res.body.data.projects[0].key).toBe(key.key);
    expect(res.body.data.projects[0]).toHaveProperty('number_of_translations');
  });

  // GET /project has a write side effect: while recomputing counts it DELETES rows that
  // duplicate an existing (source text, context) pair, and rows whose source text is empty.
  it('deletes duplicate rows while recomputing, keeping the first of each pair', async () => {
    const { key, user } = await projectFor({ supported_languages: 'en' });
    const kept = await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello', last_used_at: today() });
    const dupe = await createFrenchRow(key.key, {
      fr: 'Bonjour',
      context: '',
      namespace: 'other',
      en: 'Hello again',
      last_used_at: today(),
    });

    const res = await request(app()).get('/project/').set('Cookie', jwtCookie(user.email));

    expect(res.status).toBe(200);
    expect(await prisma.translations.findUnique({ where: { id: kept.id } })).not.toBeNull();
    expect(await prisma.translations.findUnique({ where: { id: dupe.id } })).toBeNull();
  });

  it('keeps rows that share a source text but differ by context', async () => {
    const { key, user } = await projectFor({ supported_languages: 'en' });
    const a = await createFrenchRow(key.key, { fr: '8 heures', context: 'time', last_used_at: today() });
    const b = await createFrenchRow(key.key, { fr: '8 heures', context: 'duration', last_used_at: today() });

    await request(app()).get('/project/').set('Cookie', jwtCookie(user.email));

    expect(await prisma.translations.findUnique({ where: { id: a.id } })).not.toBeNull();
    expect(await prisma.translations.findUnique({ where: { id: b.id } })).not.toBeNull();
  });

  it('deletes a row whose source text is empty', async () => {
    const { key, user } = await projectFor({ supported_languages: 'en' });
    const empty = await createFrenchRow(key.key, { fr: '', last_used_at: today() });

    await request(app()).get('/project/').set('Cookie', jwtCookie(user.email));

    expect(await prisma.translations.findUnique({ where: { id: empty.id } })).toBeNull();
  });

  it('deduplicates an English-primary project too', async () => {
    const { key, user } = await projectFor({ primary_language: 'en', supported_languages: 'fr' });
    const kept = await createEnglishRow(key.key, {
      en: 'Hello',
      fr: 'Bonjour',
      context: 'greeting', // also exercises context token counting
      last_used_at: today(),
    });
    const dupe = await createEnglishRow(key.key, {
      en: 'Hello',
      context: 'greeting',
      namespace: 'other',
      fr: 'Salut',
      last_used_at: today(),
    });

    await request(app()).get('/project/').set('Cookie', jwtCookie(user.email));

    expect(await prisma.translations.findUnique({ where: { id: kept.id } })).not.toBeNull();
    expect(await prisma.translations.findUnique({ where: { id: dupe.id } })).toBeNull();
  });

  it('lists a project that has no primary language yet', async () => {
    const { key, user } = await projectFor({ primary_language: null });

    const res = await request(app()).get('/project/').set('Cookie', jwtCookie(user.email));

    expect(res.status).toBe(200);
    expect(res.body.data.projects[0].key).toBe(key.key);
  });
});

describe('GET /project/users', () => {
  it('lists the members of a project', async () => {
    const { key, user } = await projectFor();
    const teammate = await createUser();
    await linkUserToProject(teammate.email, key.key);

    const res = await asUser(request(app()).get('/project/users'), key.key, user.email);

    expect(res.status).toBe(200);
    expect(res.body.data.users.map((u: { email: string }) => u.email).sort()).toEqual(
      [user.email, teammate.email].sort(),
    );
  });

  it('400s when the caller is not a member', async () => {
    const key = await createApiKey();
    const outsider = await createUser();

    const res = await asUser(request(app()).get('/project/users'), key.key, outsider.email);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Project not found');
  });
});

describe('POST /project/add-user-to-project', () => {
  it('adds an existing user to the project', async () => {
    const { key, user } = await ownedProject();
    const teammate = await createUser();

    const res = await asUser(request(app()).post('/project/add-user-to-project'), key.key, user.email).send({
      email: teammate.email,
    });

    expect(res.status).toBe(200);
    const links = await prisma.userProjects.findMany({ where: { translations_api_key: key.key } });
    expect(links.map((l) => l.email).sort()).toEqual([user.email, teammate.email].sort());
    // No password yet, so the invitee gets the set-password link to pass on.
    expect(res.body.data.invitation.email).toBe(teammate.email);
    expect(res.body.data.invitation.url).toContain(`/login?token=${teammate.new_user_token}`);
    expect(res.body.data.invitation.message).toContain(key.app_name);
  });

  it('creates the user row when the invitee does not exist yet', async () => {
    const { key, user } = await ownedProject();

    const res = await asUser(request(app()).post('/project/add-user-to-project'), key.key, user.email).send({
      email: 'brand-new@example.com',
    });

    expect(res.status).toBe(200);
    expect(await prisma.user.findUnique({ where: { email: 'brand-new@example.com' } })).not.toBeNull();
    expect(res.body.data.invitation.email).toBe('brand-new@example.com');
  });

  it('returns no invitation for someone who already signs in with a password', async () => {
    const { key, user } = await ownedProject();
    const teammate = await createUser();
    await prisma.password.create({ data: { email: teammate.email, password: 'hashed' } });

    const res = await asUser(request(app()).post('/project/add-user-to-project'), key.key, user.email).send({
      email: teammate.email,
    });

    expect(res.status).toBe(200);
    expect(res.body.data.invitation).toBeNull();
  });

  it('lets an instance admin manage a project they do not own', async () => {
    const key = await createApiKey();
    const admin = await createUser({ is_admin: true });

    const res = await asUser(request(app()).post('/project/add-user-to-project'), key.key, admin.email).send({
      email: 'someone@example.com',
    });

    expect(res.status).toBe(200);
    expect(await prisma.userProjects.count({ where: { translations_api_key: key.key } })).toBe(1);
  });

  it('400s Unauthorized when the caller is not a member', async () => {
    const key = await createApiKey();
    const outsider = await createUser();

    const res = await asUser(
      request(app()).post('/project/add-user-to-project'),
      key.key,
      outsider.email,
    ).send({ email: 'someone@example.com' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Unauthorized');
  });
});

describe('POST /project/remove-user-from-project', () => {
  it('removes a member', async () => {
    const { key, user } = await ownedProject();
    const teammate = await createUser();
    await linkUserToProject(teammate.email, key.key);

    const res = await asUser(
      request(app()).post('/project/remove-user-from-project'),
      key.key,
      user.email,
    ).send({ email: teammate.email });

    expect(res.status).toBe(200);
    const links = await prisma.userProjects.findMany({ where: { translations_api_key: key.key } });
    expect(links.map((l) => l.email)).toEqual([user.email]);
  });

  it('400s User not found when removing someone who is not a member', async () => {
    const { key, user } = await ownedProject();

    const res = await asUser(
      request(app()).post('/project/remove-user-from-project'),
      key.key,
      user.email,
    ).send({ email: 'not-a-member@example.com' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('User not found');
  });

  it('400s Unauthorized when the caller is not a member', async () => {
    const key = await createApiKey();
    const outsider = await createUser();
    const victim = await createUser();
    await linkUserToProject(victim.email, key.key);

    const res = await asUser(
      request(app()).post('/project/remove-user-from-project'),
      key.key,
      outsider.email,
    ).send({ email: victim.email });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Unauthorized');
    expect(await prisma.userProjects.findMany({ where: { translations_api_key: key.key } })).toHaveLength(1);
  });

  // Worth stating explicitly: being IN the project is not enough to manage its team.
  it('400s Unauthorized for a member who is not the project owner', async () => {
    const { key } = await ownedProject();
    const member = await createUser();
    await linkUserToProject(member.email, key.key);

    const res = await asUser(
      request(app()).post('/project/remove-user-from-project'),
      key.key,
      member.email,
    ).send({ email: 'anyone@example.com' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Unauthorized');
  });
});
