import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import cookieParser from 'cookie-parser';
import { createHash, randomBytes } from 'node:crypto';

import configurePassport from '~/middlewares/passport';
import { sendError } from '~/middlewares/errors';
import oauthRouter, { oauthProtocolRouter, issuerUrl, mcpUrl } from '~/controllers/oauth';
import { oauthProvider, SCOPES } from '~/service/oauth-provider';
import { sha256 } from '~/service/crypto';
import prisma from '~/prisma';
import { APP_URL } from '~/config';
import { createApiKey, createUser, linkUserToProject } from './helpers/factories';
import { jwtCookie } from './helpers/jwt';

/**
 * The OAuth 2.1 authorization server behind /mcp (MCP_PLAN.md). The protocol endpoints
 * come from `@modelcontextprotocol/sdk`; what is asserted here is our provider behind
 * them — the state machine from registration to a revoked token — and the two consent
 * calls the dashboard makes.
 *
 * Needs the OAuth tables: `npm run prisma-create-migration -- oauth_mcp` first.
 */

function app() {
  const a = express();
  a.use(express.urlencoded({ extended: true }));
  a.use(cookieParser());
  configurePassport(a);
  a.use(oauthProtocolRouter);
  a.use('/oauth', express.json(), oauthRouter);
  a.use(sendError);
  return a;
}

const REDIRECT_URI = 'http://localhost:3333/callback';

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

async function registerClient(overrides: Record<string, unknown> = {}) {
  const res = await request(app())
    .post('/register')
    .send({
      redirect_uris: [REDIRECT_URI],
      client_name: 'Test Agent',
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      ...overrides,
    });
  expect(res.status).toBe(201);
  return res.body as { client_id: string; client_secret?: string };
}

/** GET /authorize → the consent url, and the pending request id inside it. */
async function startAuthorization(clientId: string, challenge: string, scope?: string) {
  const res = await request(app())
    .get('/authorize')
    .query({
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'xyz',
      ...(scope ? { scope } : {}),
    });
  expect(res.status).toBe(302);
  const location = new URL(res.headers.location);
  expect(location.href.startsWith(`${APP_URL}/oauth/consent?`)).toBe(true);
  return location.searchParams.get('request_id')!;
}

/** A user who owns an activated project, plus the cookie the consent call needs. */
async function member() {
  const user = await createUser();
  const key = await createApiKey({ email: user.email });
  await linkUserToProject(user.email, key.key);
  return { user, key, cookie: jwtCookie(user.email) };
}

async function approve(requestId: string, cookie: string, apiKey: string) {
  const res = await request(app())
    .post('/oauth/consent')
    .set('Cookie', cookie)
    .send({ request_id: requestId, api_key: apiKey, approve: true });
  expect(res.status).toBe(200);
  const redirect = new URL(res.body.data.redirect_url);
  return { code: redirect.searchParams.get('code')!, state: redirect.searchParams.get('state') };
}

async function exchange(body: Record<string, string>) {
  return request(app()).post('/token').type('form').send(body);
}

/** The whole happy path up to a token pair, for the tests that start from there. */
async function grant(scope?: string) {
  const { user, key, cookie } = await member();
  const client = await registerClient();
  const { verifier, challenge } = pkce();
  const requestId = await startAuthorization(client.client_id, challenge, scope);
  const { code } = await approve(requestId, cookie, key.key);
  const res = await exchange({
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    client_id: client.client_id,
    redirect_uri: REDIRECT_URI,
  });
  expect(res.status).toBe(200);
  return { user, key, client, tokens: res.body as { access_token: string; refresh_token: string } };
}

beforeEach(() => {
  // nothing beyond the global truncate
});

describe('discovery', () => {
  it('serves the authorization server metadata', async () => {
    const res = await request(app()).get('/.well-known/oauth-authorization-server');
    expect(res.status).toBe(200);
    const issuer = issuerUrl();
    expect(res.body.issuer).toBe(issuer.href);
    expect(res.body.authorization_endpoint).toBe(new URL('/authorize', issuer).href);
    expect(res.body.token_endpoint).toBe(new URL('/token', issuer).href);
    expect(res.body.registration_endpoint).toBe(new URL('/register', issuer).href);
    expect(res.body.revocation_endpoint).toBe(new URL('/revoke', issuer).href);
    expect(res.body.code_challenge_methods_supported).toContain('S256');
    expect(res.body.scopes_supported).toEqual([...SCOPES]);
  });

  it('serves the protected resource metadata for /mcp', async () => {
    const res = await request(app()).get('/.well-known/oauth-protected-resource/mcp');
    expect(res.status).toBe(200);
    expect(res.body.resource).toBe(mcpUrl().href);
    expect(res.body.authorization_servers).toContain(issuerUrl().href);
    expect(res.body.scopes_supported).toEqual([...SCOPES]);
  });
});

describe('dynamic client registration', () => {
  it('creates a client row and issues no secret to a public client', async () => {
    const client = await registerClient();
    expect(client.client_id).toBeTruthy();
    expect(client.client_secret).toBeUndefined();
    const row = await prisma.oAuthClient.findUnique({ where: { client_id: client.client_id } });
    expect(row?.client_name).toBe('Test Agent');
    expect(JSON.parse(row!.redirect_uris)).toEqual([REDIRECT_URI]);
  });

  it('forgets clients that never obtained a token after 30 days', async () => {
    const old = await registerClient({ client_name: 'Old' });
    await prisma.oAuthClient.update({
      where: { client_id: old.client_id },
      data: { created_at: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000) },
    });
    await registerClient({ client_name: 'New' });
    expect(await prisma.oAuthClient.findUnique({ where: { client_id: old.client_id } })).toBeNull();
  });
});

describe('GET /authorize', () => {
  it('stores the request and redirects to the consent page', async () => {
    const client = await registerClient();
    const { challenge } = pkce();
    const requestId = await startAuthorization(client.client_id, challenge, 'i18n:read i18n:write');
    const row = await prisma.oAuthAuthorizationRequest.findUnique({ where: { id: requestId } });
    expect(row?.client_id).toBe(client.client_id);
    expect(row?.code_challenge).toBe(challenge);
    // Stored JSON-encoded: SQLite, which the self-hosted edition runs on, has no list columns.
    expect(JSON.parse(row!.scopes)).toEqual(['i18n:read', 'i18n:write']);
    expect(row?.state).toBe('xyz');
    expect(row!.expires_at.getTime()).toBeGreaterThan(Date.now() + 25 * 60 * 1000);
  });

  it('grants every scope when the client asks for none', async () => {
    const client = await registerClient();
    const requestId = await startAuthorization(client.client_id, pkce().challenge);
    const row = await prisma.oAuthAuthorizationRequest.findUnique({ where: { id: requestId } });
    expect(JSON.parse(row!.scopes)).toEqual([...SCOPES]);
  });

  it('rejects an unregistered redirect_uri before any redirect', async () => {
    const client = await registerClient();
    const res = await request(app()).get('/authorize').query({
      client_id: client.client_id,
      redirect_uri: 'https://evil.example/cb',
      response_type: 'code',
      code_challenge: pkce().challenge,
      code_challenge_method: 'S256',
    });
    expect(res.status).toBe(400);
  });
});

describe('the consent calls', () => {
  it('describes a pending request without anything secret', async () => {
    const client = await registerClient();
    const requestId = await startAuthorization(client.client_id, pkce().challenge, 'i18n:read');
    const res = await request(app()).get(`/oauth/request/${requestId}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      client_name: 'Test Agent',
      scopes: ['i18n:read'],
      expires_at: expect.any(String),
    });
    expect(JSON.stringify(res.body)).not.toContain(client.client_id);
  });

  it('404s an unknown or expired request', async () => {
    expect((await request(app()).get('/oauth/request/nope')).status).toBe(404);
    const client = await registerClient();
    const requestId = await startAuthorization(client.client_id, pkce().challenge);
    await prisma.oAuthAuthorizationRequest.update({
      where: { id: requestId },
      data: { expires_at: new Date(Date.now() - 1000) },
    });
    expect((await request(app()).get(`/oauth/request/${requestId}`)).status).toBe(404);
  });

  it('requires the dashboard session', async () => {
    const res = await request(app())
      .post('/oauth/consent')
      .send({ request_id: 'x', api_key: 'y', approve: true });
    expect(res.status).toBe(401);
  });

  it('400s when the user is not a member of the project', async () => {
    const { cookie } = await member();
    const someoneElses = await createApiKey();
    const client = await registerClient();
    const requestId = await startAuthorization(client.client_id, pkce().challenge);
    const res = await request(app())
      .post('/oauth/consent')
      .set('Cookie', cookie)
      .send({ request_id: requestId, api_key: someoneElses.key, approve: true });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Project not found');
    expect(await prisma.oAuthAuthorizationCode.count()).toBe(0);
  });

  it('approves: mints a code bound to the user and the project, consumes the request', async () => {
    const { user, key, cookie } = await member();
    const client = await registerClient();
    const { challenge } = pkce();
    const requestId = await startAuthorization(client.client_id, challenge, 'i18n:read');
    const { code, state } = await approve(requestId, cookie, key.key);
    expect(code).toBeTruthy();
    expect(state).toBe('xyz');
    const row = await prisma.oAuthAuthorizationCode.findUnique({ where: { code_hash: sha256(code) } });
    expect(row).toMatchObject({
      client_id: client.client_id,
      user_email: user.email,
      api_key: key.key,
      code_challenge: challenge,
      scopes: JSON.stringify(['i18n:read']),
      used_at: null,
    });
    expect(await prisma.oAuthAuthorizationRequest.findUnique({ where: { id: requestId } })).toBeNull();
  });

  it('denies: sends access_denied back to the client, mints nothing', async () => {
    const { key, cookie } = await member();
    const client = await registerClient();
    const requestId = await startAuthorization(client.client_id, pkce().challenge);
    const res = await request(app())
      .post('/oauth/consent')
      .set('Cookie', cookie)
      .send({ request_id: requestId, api_key: key.key, approve: false });
    expect(res.status).toBe(200);
    const redirect = new URL(res.body.data.redirect_url);
    expect(redirect.origin + redirect.pathname).toBe(REDIRECT_URI);
    expect(redirect.searchParams.get('error')).toBe('access_denied');
    expect(redirect.searchParams.get('state')).toBe('xyz');
    expect(await prisma.oAuthAuthorizationCode.count()).toBe(0);
  });
});

describe('POST /token', () => {
  it('exchanges a code once, with PKCE, for a 1-hour access token and a refresh token', async () => {
    const { user, key, client, tokens } = await grant('i18n:read i18n:write');
    expect(tokens.access_token).toBeTruthy();
    expect(tokens.refresh_token).toBeTruthy();

    const info = await oauthProvider.verifyAccessToken(tokens.access_token);
    expect(info.clientId).toBe(client.client_id);
    expect(info.scopes).toEqual(['i18n:read', 'i18n:write']);
    expect(info.extra).toEqual({ userEmail: user.email, apiKey: key.key });
    expect(info.expiresAt! * 1000).toBeGreaterThan(Date.now() + 55 * 60 * 1000);
    expect(info.expiresAt! * 1000).toBeLessThanOrEqual(Date.now() + 60 * 60 * 1000);

    // stored as hashes only
    const row = await prisma.oAuthToken.findUnique({
      where: { access_token_hash: sha256(tokens.access_token) },
    });
    expect(row?.refresh_token_hash).toBe(sha256(tokens.refresh_token));
  });

  it('refuses the same code a second time', async () => {
    const { key, cookie } = await member();
    const client = await registerClient();
    const { verifier, challenge } = pkce();
    const requestId = await startAuthorization(client.client_id, challenge);
    const { code } = await approve(requestId, cookie, key.key);
    const body = {
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      client_id: client.client_id,
    };
    expect((await exchange(body)).status).toBe(200);
    const again = await exchange(body);
    expect(again.status).toBe(400);
    expect(again.body.error).toBe('invalid_grant');
  });

  it('refuses a wrong PKCE verifier', async () => {
    const { key, cookie } = await member();
    const client = await registerClient();
    const { challenge } = pkce();
    const requestId = await startAuthorization(client.client_id, challenge);
    const { code } = await approve(requestId, cookie, key.key);
    const res = await exchange({
      grant_type: 'authorization_code',
      code,
      code_verifier: pkce().verifier,
      client_id: client.client_id,
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_grant');
    // the wrong verifier did not burn the code
    const row = await prisma.oAuthAuthorizationCode.findUnique({ where: { code_hash: sha256(code) } });
    expect(row?.used_at).toBeNull();
  });

  it('refuses a code minted for another client', async () => {
    const { key, cookie } = await member();
    const client = await registerClient();
    const thief = await registerClient({ client_name: 'Thief' });
    const { verifier, challenge } = pkce();
    const requestId = await startAuthorization(client.client_id, challenge);
    const { code } = await approve(requestId, cookie, key.key);
    const res = await exchange({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      client_id: thief.client_id,
    });
    expect(res.status).toBe(400);
  });

  it('rotates on refresh: new pair works, old pair is dead', async () => {
    const { client, tokens } = await grant();
    const res = await exchange({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: client.client_id,
    });
    expect(res.status).toBe(200);
    expect(res.body.access_token).not.toBe(tokens.access_token);
    await expect(oauthProvider.verifyAccessToken(res.body.access_token)).resolves.toBeTruthy();
    await expect(oauthProvider.verifyAccessToken(tokens.access_token)).rejects.toThrow();
    const replay = await exchange({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: client.client_id,
    });
    expect(replay.status).toBe(400);
  });

  it('will not widen scopes on refresh', async () => {
    const { client, tokens } = await grant('i18n:read');
    const res = await exchange({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: client.client_id,
      scope: 'i18n:read i18n:account',
    });
    expect(res.status).toBe(400);
  });
});

describe('token lifetime', () => {
  it('rejects an expired access token', async () => {
    const { tokens } = await grant();
    await prisma.oAuthToken.update({
      where: { access_token_hash: sha256(tokens.access_token) },
      data: { access_expires_at: new Date(Date.now() - 1000) },
    });
    await expect(oauthProvider.verifyAccessToken(tokens.access_token)).rejects.toThrow(/expired/i);
  });

  it('rejects a token nobody minted', async () => {
    await expect(oauthProvider.verifyAccessToken('not-a-token')).rejects.toThrow();
  });

  it('POST /revoke kills the pair, by either half', async () => {
    const { client, tokens } = await grant();
    const res = await request(app())
      .post('/revoke')
      .type('form')
      .send({ token: tokens.refresh_token, client_id: client.client_id });
    expect(res.status).toBe(200);
    await expect(oauthProvider.verifyAccessToken(tokens.access_token)).rejects.toThrow();
    const refresh = await exchange({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: client.client_id,
    });
    expect(refresh.status).toBe(400);
  });
});
