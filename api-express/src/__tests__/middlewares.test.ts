import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { catchErrors, notFound, sendError } from '~/middlewares/errors';
import userCount, { flushUsage } from '~/middlewares/user-count';
import configurePassport from '~/middlewares/passport';
import { withBearerToken } from '~/middlewares/withBearerToken';
import { cookieOptions, logoutCookieOptions } from '~/utils/cookie';
import { COOKIE_NAME, SECRET } from '~/config';
import prisma from '~/prisma';
import { createApiKey, createUser, auth } from './helpers/factories';
import type { CustomError } from '~/types/error';

describe('catchErrors', () => {
  it('forwards a rejected async handler to the error middleware', async () => {
    const app = express();
    app.get(
      '/boom',
      catchErrors(async () => {
        throw new Error('kaboom');
      }),
    );
    app.use(sendError);

    const res = await request(app).get('/boom');

    expect(res.status).toBe(500);
    expect(res.body.error_code).toBe('SERVER_ERROR');
  });

  it('forwards a synchronous throw too', async () => {
    const app = express();
    app.get(
      '/boom',
      catchErrors(() => {
        throw new Error('sync kaboom');
      }),
    );
    app.use(sendError);

    expect((await request(app).get('/boom')).status).toBe(500);
  });

  it('leaves a handler that responds normally alone', async () => {
    const app = express();
    app.get(
      '/ok',
      catchErrors(async (_req, res) => void res.status(200).send({ ok: true })),
    );
    app.use(sendError);

    expect((await request(app).get('/ok')).body).toEqual({ ok: true });
  });
});

describe('notFound', () => {
  it('returns a 404 JSON response with the path', async () => {
    const app = express();
    app.use(notFound);

    const res = await request(app).get('/nope/at/all').set('Accept', 'application/json');

    expect(res.status).toBe(404);
    expect(res.body.error_code).toBe('NOT_FOUND');
    expect(res.body.path).toBe('/nope/at/all');
  });

  it('returns markdown when the client prefers it', async () => {
    const app = express();
    app.use(notFound);

    const res = await request(app).get('/nope').set('Accept', 'text/markdown');

    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toContain('text/markdown');
    expect(res.text).toContain('# 404');
  });
});

describe('sendError', () => {
  it('never leaks the underlying message to the client', async () => {
    const app = express();
    app.get(
      '/boom',
      catchErrors(async () => {
        throw new Error('SECRET DB CONNECTION STRING');
      }),
    );
    app.use(sendError);

    const res = await request(app).get('/boom');

    expect(JSON.stringify(res.body)).not.toContain('SECRET');
  });

  it('honours a status carried on the error', async () => {
    const app = express();
    app.get(
      '/forbidden',
      catchErrors(async () => {
        const e = new Error('nope') as CustomError;
        e.status = 403;
        throw e;
      }),
    );
    app.use(sendError);

    expect((await request(app).get('/forbidden')).status).toBe(403);
  });
});

describe('userCount', () => {
  /** userCount mounted WITHOUT withBearerToken, so `apiKeyInfos` is absent. */
  function appWithoutAuth() {
    const app = express();
    app.get('/x', userCount('translate'), (_req, res) => void res.status(200).send({ ok: true }));
    app.use(sendError);
    return app;
  }

  it('errors when it runs before the bearer-token middleware', async () => {
    const res = await request(appWithoutAuth()).get('/x');
    expect(res.status).toBe(500);
  });

  it('survives the database failing, and still serves the route', async () => {
    const app = express();
    app.get(
      '/x',
      withBearerToken,
      userCount('translate'),
      (_req, res) => void res.status(200).send({ ok: true }),
    );
    app.use(sendError);
    const key = await createApiKey();

    const spy = vi.spyOn(prisma.usage, 'upsert').mockRejectedValueOnce(new Error('db down'));
    const res = await request(app).get('/x').set(auth(key.key));
    // analytics must never break anything — not the request, not the flush loop
    await expect(flushUsage()).resolves.toBeUndefined();
    spy.mockRestore();

    expect(res.status).toBe(200);
  });

  it('increments translate_req on an EXISTING usage row', async () => {
    const app = express();
    app.get(
      '/t',
      withBearerToken,
      userCount('translate'),
      (_req, res) => void res.status(200).send({ ok: true }),
    );
    app.use(sendError);
    const key = await createApiKey();

    // first call buffers a new row, second increments the row the flush created — the
    // flush upsert has both a create and an increment path
    await request(app).get('/t').set(auth(key.key));
    await flushUsage();
    const created = await prisma.usage.findFirst({ where: { translations_api_key: key.key } });
    await request(app).get('/t').set(auth(key.key)).set({ unique_id: created!.unique_id });
    await flushUsage();

    const usage = await prisma.usage.findFirst({ where: { unique_id: created!.unique_id } });
    expect(usage?.translate_req).toBe(2);
    expect(usage?.translations_req).toBe(0);
  });

  it('increments translations_req on an EXISTING usage row', async () => {
    const app = express();
    app.get(
      '/t',
      withBearerToken,
      userCount('translations'),
      (_req, res) => void res.status(200).send({ ok: true }),
    );
    app.use(sendError);
    const key = await createApiKey();

    await request(app).get('/t').set(auth(key.key));
    await flushUsage();
    const created = await prisma.usage.findFirst({ where: { translations_api_key: key.key } });
    await request(app).get('/t').set(auth(key.key)).set({ unique_id: created!.unique_id });
    await flushUsage();

    const usage = await prisma.usage.findFirst({ where: { unique_id: created!.unique_id } });
    expect(usage?.translate_req).toBe(0);
    expect(usage?.translations_req).toBe(2);
  });

  it('counts a translate route separately from a translations route', async () => {
    const app = express();
    app.get(
      '/t',
      withBearerToken,
      userCount('translate'),
      (_req, res) => void res.status(200).send({ ok: true }),
    );
    app.use(sendError);
    const key = await createApiKey();

    await request(app).get('/t').set(auth(key.key));
    await flushUsage();

    const usage = await prisma.usage.findFirst({ where: { translations_api_key: key.key } });
    expect(usage?.translate_req).toBe(1);
    expect(usage?.translations_req).toBe(0);
  });

  it('a request buffers its count in memory: nothing hits the database before the flush', async () => {
    const app = express();
    app.get(
      '/t',
      withBearerToken,
      userCount('translate'),
      (_req, res) => void res.status(200).send({ ok: true }),
    );
    app.use(sendError);
    const key = await createApiKey();

    await request(app).get('/t').set(auth(key.key));

    expect(await prisma.usage.findFirst({ where: { translations_api_key: key.key } })).toBeNull();
    await flushUsage();
    expect(await prisma.usage.findFirst({ where: { translations_api_key: key.key } })).not.toBeNull();
  });
});

describe('passport user strategy', () => {
  function app() {
    const a = express();
    const cookieParser = require('cookie-parser');
    a.use(cookieParser());
    configurePassport(a);
    const passport = require('passport');
    a.get(
      '/me',
      passport.authenticate('user', { session: false, failWithError: true }),
      (req: express.Request, res: express.Response) =>
        void res
          .status(200)
          .send({ email: (req as express.Request & { user: { email: string } }).user.email }),
    );
    a.use(sendError);
    return a;
  }

  it('accepts a token for an existing user', async () => {
    const user = await createUser();
    const res = await request(app())
      .get('/me')
      .set('Cookie', `${COOKIE_NAME}=${jwt.sign({ email: user.email }, SECRET)}`);
    expect(res.status).toBe(200);
    expect(res.body.email).toBe(user.email);
  });

  it('rejects a token whose payload carries no email', async () => {
    const res = await request(app())
      .get('/me')
      .set('Cookie', `${COOKIE_NAME}=${jwt.sign({ notEmail: 'x' }, SECRET)}`);
    expect(res.status).toBe(401);
  });

  it('rejects a token signed with the wrong secret', async () => {
    const user = await createUser();
    const res = await request(app())
      .get('/me')
      .set('Cookie', `${COOKIE_NAME}=${jwt.sign({ email: user.email }, 'not-the-secret')}`);
    expect(res.status).toBe(401);
  });

  it('rejects a token whose payload is a bare string, not an object', async () => {
    const res = await request(app())
      .get('/me')
      .set('Cookie', `${COOKIE_NAME}=${jwt.sign('not-an-object', SECRET)}`);
    expect(res.status).toBe(401);
  });

  it('rejects a malformed token', async () => {
    const res = await request(app()).get('/me').set('Cookie', `${COOKIE_NAME}=not-a-jwt`);
    expect(res.status).toBe(401);
  });

  it('reads the token from the Authorization header with the JWT scheme', async () => {
    const user = await createUser();
    const res = await request(app())
      .get('/me')
      .set('Authorization', `JWT ${jwt.sign({ email: user.email }, SECRET)}`);
    expect(res.status).toBe(200);
  });

  it('surfaces a database failure as an error, not as an anonymous user', async () => {
    const user = await createUser();
    const spy = vi.spyOn(prisma.user, 'findUnique').mockRejectedValueOnce(new Error('db down'));
    const res = await request(app())
      .get('/me')
      .set('Cookie', `${COOKIE_NAME}=${jwt.sign({ email: user.email }, SECRET)}`);
    spy.mockRestore();
    expect(res.status).toBe(500); // infrastructure failure, not bad credentials
  });
});

describe('cookie options', () => {
  const original = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = original;
  });

  it('needs no domain: the API and the dashboard share one origin', () => {
    // vitest.config.ts sets APP_URL to an https origin, so the cookie is secure.
    expect(cookieOptions()).toMatchObject({ sameSite: 'lax', secure: true, httpOnly: true });
    expect(cookieOptions()).not.toHaveProperty('domain');
    expect(logoutCookieOptions()).toMatchObject({ sameSite: 'lax', secure: true, httpOnly: true });
    expect(logoutCookieOptions()).not.toHaveProperty('domain');
  });

  it('gives the auth cookie a long life and the logout cookie none', () => {
    process.env.NODE_ENV = 'production';
    expect(cookieOptions().maxAge).toBeGreaterThan(0);
    expect(logoutCookieOptions()).not.toHaveProperty('maxAge');
  });
});

describe('withBearerToken — infrastructure failure', () => {
  it('forwards a database failure to the error handler instead of hanging', async () => {
    const app = express();
    app.get('/x', withBearerToken, (_req, res) => void res.status(200).send({ ok: true }));
    app.use(sendError);
    const key = await createApiKey();

    const spy = vi
      .spyOn(prisma.translationsApiKeys, 'findUnique')
      .mockRejectedValueOnce(new Error('db down'));
    const res = await request(app).get('/x').set(auth(key.key));
    spy.mockRestore();

    // a response is always written — the defect this guards against was silence
    expect(res.status).toBe(500);
    expect(res.body.ok).toBe(false);
  });
});
