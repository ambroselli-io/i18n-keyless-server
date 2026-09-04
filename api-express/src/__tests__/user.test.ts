import { describe, it, expect } from 'vitest';
import request from 'supertest';
import userRouter from '~/controllers/user';
import usersRouter from '~/controllers/users';
import rootRouter from '~/controllers/root';
import prisma from '~/prisma';
import { COOKIE_NAME } from '~/config';
import { makeApp } from './helpers/app';
import { createApiKey, createUser } from './helpers/factories';
import { jwtCookie } from './helpers/jwt';

const userApp = () => makeApp('/user', userRouter, { passport: true });

describe('POST /user/connexion', () => {
  it('400s without an email', async () => {
    const res = await request(userApp()).post('/user/connexion').send({ email: '', passwordUser: 'hunter2' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/email/i);
  });

  it('400s without a password', async () => {
    const res = await request(userApp())
      .post('/user/connexion')
      .send({ email: 'a@example.com', passwordUser: '' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/mot de passe/i);
  });

  it('400s for an email with no account, without revealing more', async () => {
    const res = await request(userApp())
      .post('/user/connexion')
      .send({ email: 'ghost@example.com', passwordUser: 'hunter2' });
    expect(res.status).toBe(400);
    expect(res.body.data.user).toBeNull();
  });

  it('refuses first sign-in without the new_user_token', async () => {
    const user = await createUser();
    const res = await request(userApp())
      .post('/user/connexion')
      .send({ email: user.email, passwordUser: 'hunter2' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Invalid token');
    expect(await prisma.password.findFirst({ where: { email: user.email } })).toBeNull();
  });

  it('sets the password on first sign-in when the new_user_token matches', async () => {
    const user = await createUser();
    const res = await request(userApp()).post('/user/connexion').send({
      email: user.email,
      passwordUser: 'hunter2',
      newUserToken: user.new_user_token,
    });

    expect(res.status).toBe(200);
    const stored = await prisma.password.findFirst({ where: { email: user.email } });
    expect(stored).not.toBeNull();
    // stored hashed, never in clear
    expect(stored?.password).not.toBe('hunter2');
    expect([res.headers['set-cookie']].flat().join(';')).toContain(COOKIE_NAME);
  });

  it('signs in with the right password afterwards', async () => {
    const user = await createUser();
    await request(userApp()).post('/user/connexion').send({
      email: user.email,
      passwordUser: 'hunter2',
      newUserToken: user.new_user_token,
    });

    const res = await request(userApp())
      .post('/user/connexion')
      .send({ email: user.email, passwordUser: 'hunter2' });

    expect(res.status).toBe(200);
    expect(res.body.data.user.email).toBe(user.email);
  });

  it('rejects a wrong password', async () => {
    const user = await createUser();
    await request(userApp()).post('/user/connexion').send({
      email: user.email,
      passwordUser: 'hunter2',
      newUserToken: user.new_user_token,
    });

    const res = await request(userApp())
      .post('/user/connexion')
      .send({ email: user.email, passwordUser: 'wrong' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Wrong email or password');
  });

  it('sets a password when the stored one is blank, without asking for a token', async () => {
    const user = await createUser();
    await prisma.password.create({ data: { email: user.email, password: '   ' } });

    const res = await request(userApp())
      .post('/user/connexion')
      .send({ email: user.email, passwordUser: 'hunter2' });

    expect(res.status).toBe(200);
    const stored = await prisma.password.findFirst({ where: { email: user.email } });
    expect(stored?.password?.trim()).toBeTruthy();
    expect(stored?.password).not.toBe('hunter2');
  });

  it('trims whitespace around the email', async () => {
    const user = await createUser();
    const res = await request(userApp())
      .post('/user/connexion')
      .send({
        email: `  ${user.email}  `,
        passwordUser: 'hunter2',
        newUserToken: user.new_user_token,
      });
    expect(res.status).toBe(200);
  });
});

describe('GET /user/me', () => {
  it('rejects an unauthenticated request', async () => {
    const res = await request(userApp()).get('/user/me');
    expect(res.status).toBe(401);
  });

  it('returns the signed-in user', async () => {
    const user = await createUser();
    const res = await request(userApp()).get('/user/me').set('Cookie', jwtCookie(user.email));

    expect(res.status).toBe(200);
    expect(res.body.data.user.email).toBe(user.email);
  });

  it('rejects a JWT signed for an email with no user row', async () => {
    const res = await request(userApp()).get('/user/me').set('Cookie', jwtCookie('nobody@example.com'));
    expect(res.status).toBe(401);
  });
});

describe('POST /user/logout', () => {
  it('clears the auth cookie', async () => {
    const user = await createUser();
    const res = await request(userApp()).post('/user/logout').set('Cookie', jwtCookie(user.email));

    expect(res.status).toBe(200);
    expect([res.headers['set-cookie']].flat().join(';')).toContain(COOKIE_NAME);
  });
});

describe('GET /users/count', () => {
  it('counts the api keys', async () => {
    await createApiKey();
    await createApiKey();

    const res = await request(makeApp('/users', usersRouter)).get('/users/count');

    expect(res.status).toBe(200);
    expect(res.body.data.count).toBe(2);
  });
});

describe('GET / (root)', () => {
  it('answers ok with a content security policy', async () => {
    const res = await request(makeApp('/', rootRouter)).get('/');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
  });
});
