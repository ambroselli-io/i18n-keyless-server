import type { Response } from 'express';
import { nanoid } from 'nanoid';
import type { OAuthClient } from '@prisma/client';
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import {
  InvalidGrantError,
  InvalidScopeError,
  InvalidTokenError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import prisma from '~/prisma';
import { appUrl } from '~/service/instance-settings';
import { sha256 } from '~/service/crypto';

/**
 * The OAuth 2.1 authorization server behind the MCP endpoint (see MCP_PLAN.md).
 *
 * `@modelcontextprotocol/sdk` owns the protocol — `/authorize`, `/token`, `/register`,
 * `/revoke`, PKCE, the metadata documents. This module owns the state: which clients
 * exist, which requests await consent, which codes and tokens are live, and whom they
 * bind. Every code and token is stored as a sha256 hex only; a database read must never
 * be a token leak.
 *
 * A grant binds one user AND one project. That is what the consent page decides, and what
 * every MCP tool closes over: `AuthInfo.extra` carries `{ userEmail, apiKey }`.
 */

export const SCOPES = ['i18n:read', 'i18n:write', 'i18n:account'] as const;
export type Scope = (typeof SCOPES)[number];

export function isScope(value: string): value is Scope {
  return (SCOPES as readonly string[]).includes(value);
}

const ACCESS_TOKEN_TTL_S = 60 * 60; // 1 hour
const REFRESH_TOKEN_TTL_S = 30 * 24 * 60 * 60; // 30 days
const CODE_TTL_S = 10 * 60; // 10 minutes, per the OAuth 2.1 recommendation
/** Long enough for signup + Stripe Checkout, which happen inside the flow. */
const REQUEST_TTL_S = 30 * 60;
/** A registered client that never obtained a token is forgotten after this. */
const STALE_CLIENT_DAYS = 30;

/**
 * The list columns are JSON-encoded strings (see `OAuthClient` in schema.prisma: SQLite,
 * which the self-hosted edition runs on, has no list columns). These two are the only
 * place the encoding is known.
 */
function packList(list: readonly string[]): string {
  return JSON.stringify(list);
}
function unpackList(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

const inSeconds = (seconds: number) => new Date(Date.now() + seconds * 1000);

/** The row, in the shape the SDK's handlers read. */
function toClientInformation(row: OAuthClient): OAuthClientInformationFull {
  return {
    client_id: row.client_id,
    client_secret: row.client_secret ?? undefined,
    client_secret_expires_at: row.client_secret_expires_at ?? undefined,
    client_id_issued_at: Math.floor(row.created_at.getTime() / 1000),
    client_name: row.client_name ?? undefined,
    redirect_uris: unpackList(row.redirect_uris),
    grant_types: unpackList(row.grant_types),
    response_types: unpackList(row.response_types),
    token_endpoint_auth_method: row.token_endpoint_auth_method ?? undefined,
    scope: row.scope ?? undefined,
  };
}

const clientsStore: OAuthRegisteredClientsStore = {
  async getClient(clientId) {
    const row = await prisma.oAuthClient.findUnique({ where: { client_id: clientId } });
    return row ? toClientInformation(row) : undefined;
  },

  /**
   * Dynamic client registration (RFC 7591). The SDK generates the id and the secret; MCP
   * clients are public clients (`token_endpoint_auth_method: 'none'`) and get no secret.
   *
   * The endpoint is open by design — we cannot pre-register every agent — so the table is
   * kept bounded: on every registration, clients that never obtained a token and are older
   * than STALE_CLIENT_DAYS are dropped. The SDK also rate-limits the endpoint per IP.
   */
  async registerClient(client) {
    const clientId = (client as Partial<OAuthClientInformationFull>).client_id ?? nanoid(24);
    await pruneStaleClients();
    const row = await prisma.oAuthClient.create({
      data: {
        client_id: clientId,
        client_secret: client.client_secret ?? null,
        client_secret_expires_at: client.client_secret_expires_at ?? null,
        client_name: client.client_name ?? null,
        redirect_uris: packList(client.redirect_uris),
        grant_types: packList(client.grant_types ?? ['authorization_code', 'refresh_token']),
        response_types: packList(client.response_types ?? ['code']),
        token_endpoint_auth_method: client.token_endpoint_auth_method ?? null,
        scope: client.scope ?? null,
      },
    });
    return toClientInformation(row);
  },
};

async function pruneStaleClients() {
  const cutoff = new Date(Date.now() - STALE_CLIENT_DAYS * 24 * 60 * 60 * 1000);
  const stale = await prisma.oAuthClient.findMany({
    where: { created_at: { lt: cutoff } },
    select: { client_id: true },
  });
  if (stale.length === 0) return;
  const withTokens = await prisma.oAuthToken.findMany({
    where: { client_id: { in: stale.map((c) => c.client_id) } },
    select: { client_id: true },
    distinct: ['client_id'],
  });
  const keep = new Set(withTokens.map((t) => t.client_id));
  const drop = stale.map((c) => c.client_id).filter((id) => !keep.has(id));
  if (drop.length === 0) return;
  await prisma.oAuthClient.deleteMany({ where: { client_id: { in: drop } } });
  await prisma.oAuthAuthorizationRequest.deleteMany({ where: { client_id: { in: drop } } });
}

/** The scopes a request asked for, or every scope when it asked for none. */
function requestedScopes(scopes: string[] | undefined): Scope[] {
  if (!scopes || scopes.length === 0) return [...SCOPES];
  const unknown = scopes.filter((scope) => !isScope(scope));
  if (unknown.length > 0) {
    throw new InvalidScopeError(`Unknown scope(s): ${unknown.join(', ')}`);
  }
  return scopes as Scope[];
}

async function mintTokens({
  clientId,
  userEmail,
  apiKey,
  scopes,
}: {
  clientId: string;
  userEmail: string;
  apiKey: string;
  scopes: string[];
}): Promise<OAuthTokens> {
  const accessToken = nanoid(32);
  const refreshToken = nanoid(32);
  await prisma.oAuthToken.create({
    data: {
      access_token_hash: sha256(accessToken),
      refresh_token_hash: sha256(refreshToken),
      client_id: clientId,
      user_email: userEmail,
      api_key: apiKey,
      scopes: packList(scopes),
      // The row lives as long as the refresh token; the access token's own expiry is
      // checked against `expires_in` at verification time through `access_expires_at`.
      expires_at: inSeconds(REFRESH_TOKEN_TTL_S),
      access_expires_at: inSeconds(ACCESS_TOKEN_TTL_S),
    },
  });
  return {
    access_token: accessToken,
    token_type: 'bearer',
    expires_in: ACCESS_TOKEN_TTL_S,
    refresh_token: refreshToken,
    scope: scopes.join(' '),
  };
}

export const oauthProvider: OAuthServerProvider = {
  get clientsStore() {
    return clientsStore;
  },

  /**
   * Step one of the flow: remember what the client asked for, send the human to the
   * consent page. The page comes back through `approveAuthorizationRequest` below.
   */
  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response) {
    const scopes = requestedScopes(params.scopes);
    const request = await prisma.oAuthAuthorizationRequest.create({
      data: {
        id: nanoid(24),
        client_id: client.client_id,
        redirect_uri: params.redirectUri,
        code_challenge: params.codeChallenge,
        state: params.state ?? null,
        scopes: packList(scopes),
        resource: params.resource?.href ?? null,
        expires_at: inSeconds(REQUEST_TTL_S),
      },
    });
    res.redirect(consentUrl(request.id));
  },

  async challengeForAuthorizationCode(client, authorizationCode) {
    const code = await prisma.oAuthAuthorizationCode.findUnique({
      where: { code_hash: sha256(authorizationCode) },
    });
    if (!code || code.client_id !== client.client_id) {
      throw new InvalidGrantError('Invalid authorization code');
    }
    return code.code_challenge;
  },

  async exchangeAuthorizationCode(client, authorizationCode, _codeVerifier, redirectUri) {
    const codeHash = sha256(authorizationCode);
    const code = await prisma.oAuthAuthorizationCode.findUnique({ where: { code_hash: codeHash } });
    if (!code || code.client_id !== client.client_id) {
      throw new InvalidGrantError('Invalid authorization code');
    }
    if (code.expires_at.getTime() < Date.now()) {
      throw new InvalidGrantError('Authorization code expired');
    }
    if (redirectUri && redirectUri !== code.redirect_uri) {
      throw new InvalidGrantError('redirect_uri does not match the authorization request');
    }
    // A code is single-use. The conditional update is the lock: two concurrent exchanges
    // of one code see exactly one `count: 1`.
    const claimed = await prisma.oAuthAuthorizationCode.updateMany({
      where: { code_hash: codeHash, used_at: null },
      data: { used_at: new Date() },
    });
    if (claimed.count !== 1) {
      throw new InvalidGrantError('Authorization code already used');
    }
    return mintTokens({
      clientId: client.client_id,
      userEmail: code.user_email,
      apiKey: code.api_key,
      scopes: unpackList(code.scopes),
    });
  },

  /** Refresh tokens rotate: the old pair is revoked the moment a new one is issued. */
  async exchangeRefreshToken(client, refreshToken, scopes) {
    const current = await prisma.oAuthToken.findUnique({
      where: { refresh_token_hash: sha256(refreshToken) },
    });
    if (!current || current.client_id !== client.client_id || current.revoked_at) {
      throw new InvalidGrantError('Invalid refresh token');
    }
    if (current.expires_at.getTime() < Date.now()) {
      throw new InvalidGrantError('Refresh token expired');
    }
    const currentScopes = unpackList(current.scopes);
    let granted = currentScopes;
    if (scopes && scopes.length > 0) {
      const widening = scopes.filter((scope) => !currentScopes.includes(scope));
      if (widening.length > 0) {
        throw new InvalidScopeError(`A refresh cannot add scopes: ${widening.join(', ')}`);
      }
      granted = scopes;
    }
    await prisma.oAuthToken.update({
      where: { access_token_hash: current.access_token_hash },
      data: { revoked_at: new Date() },
    });
    return mintTokens({
      clientId: client.client_id,
      userEmail: current.user_email,
      apiKey: current.api_key,
      scopes: granted,
    });
  },

  async verifyAccessToken(token): Promise<AuthInfo> {
    const row = await prisma.oAuthToken.findUnique({ where: { access_token_hash: sha256(token) } });
    if (!row || row.revoked_at) {
      throw new InvalidTokenError('Invalid access token');
    }
    if (row.access_expires_at.getTime() < Date.now()) {
      throw new InvalidTokenError('Access token expired');
    }
    return {
      token,
      clientId: row.client_id,
      scopes: unpackList(row.scopes),
      expiresAt: Math.floor(row.access_expires_at.getTime() / 1000),
      extra: { userEmail: row.user_email, apiKey: row.api_key },
    };
  },

  /** Either half of a pair revokes the whole pair. An unknown token is a no-op, per RFC 7009. */
  async revokeToken(client, request: OAuthTokenRevocationRequest) {
    const hash = sha256(request.token);
    await prisma.oAuthToken.updateMany({
      where: {
        client_id: client.client_id,
        revoked_at: null,
        OR: [{ access_token_hash: hash }, { refresh_token_hash: hash }],
      },
      data: { revoked_at: new Date() },
    });
  },
};

export function consentUrl(requestId: string) {
  return `${appUrl()}/oauth/consent?request_id=${encodeURIComponent(requestId)}`;
}

/** What the consent page shows: nothing secret, nothing the client did not say itself. */
export async function describeAuthorizationRequest(requestId: string) {
  const request = await prisma.oAuthAuthorizationRequest.findUnique({ where: { id: requestId } });
  if (!request || request.expires_at.getTime() < Date.now()) return null;
  const client = await prisma.oAuthClient.findUnique({ where: { client_id: request.client_id } });
  return {
    client_name: client?.client_name ?? 'An MCP client',
    scopes: unpackList(request.scopes),
    expires_at: request.expires_at.toISOString(),
  };
}

function redirectWith(redirectUri: string, params: Record<string, string | null | undefined>) {
  const url = new URL(redirectUri);
  for (const [name, value] of Object.entries(params)) {
    if (value) url.searchParams.set(name, value);
  }
  return url.toString();
}

export type ConsentDecision =
  | { ok: true; redirect_url: string }
  | { ok: false; status: 400 | 404; error: string };

/**
 * The human said yes, for one project. The caller has already authenticated them; this
 * checks they are a member of that project, mints the code, and hands back where to send
 * the browser. The pending request is consumed either way.
 */
export async function approveAuthorizationRequest({
  requestId,
  userEmail,
  apiKey,
}: {
  requestId: string;
  userEmail: string;
  apiKey: string;
}): Promise<ConsentDecision> {
  const request = await prisma.oAuthAuthorizationRequest.findUnique({ where: { id: requestId } });
  if (!request || request.expires_at.getTime() < Date.now()) {
    return { ok: false, status: 404, error: 'Request not found or expired' };
  }
  const membership = await prisma.userProjects.findFirst({
    where: {
      email: userEmail,
      TranslationsApiKeys: { key: apiKey, activated_at: { not: null } },
    },
  });
  if (!membership) {
    return { ok: false, status: 400, error: 'Project not found' };
  }
  const code = nanoid(32);
  await prisma.oAuthAuthorizationCode.create({
    data: {
      code_hash: sha256(code),
      client_id: request.client_id,
      user_email: userEmail,
      api_key: apiKey,
      redirect_uri: request.redirect_uri,
      code_challenge: request.code_challenge,
      scopes: request.scopes, // already packed: copied column to column
      resource: request.resource,
      expires_at: inSeconds(CODE_TTL_S),
    },
  });
  await prisma.oAuthAuthorizationRequest.delete({ where: { id: requestId } });
  return { ok: true, redirect_url: redirectWith(request.redirect_uri, { code, state: request.state }) };
}

export async function denyAuthorizationRequest(requestId: string): Promise<ConsentDecision> {
  const request = await prisma.oAuthAuthorizationRequest.findUnique({ where: { id: requestId } });
  if (!request || request.expires_at.getTime() < Date.now()) {
    return { ok: false, status: 404, error: 'Request not found or expired' };
  }
  await prisma.oAuthAuthorizationRequest.delete({ where: { id: requestId } });
  return {
    ok: true,
    redirect_url: redirectWith(request.redirect_uri, {
      error: 'access_denied',
      error_description: 'The user denied the request',
      state: request.state,
    }),
  };
}
