/**
 * The surfaces that restate the router — and drift from it silently.
 *
 * A route is declared once, in a controller. It is then *described* in `controllers/openapi.ts`
 * (what an agent reads), listed in the public MCP tool listing, and called by the dashboard
 * and the SDKs. None of those copies fails to compile when the route changes. These tests
 * read the router from the source (`helpers/routes.ts`) and hold each copy to it.
 *
 * Adding a route therefore fails here until it is documented in `openapi.ts`, or listed in
 * `INTERNAL_ROUTES` with a reason. That is the point.
 */
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import express from 'express';
import cors from 'cors';
import openapiRouter from '~/controllers/openapi';
import { apiRoutes, type Method } from './helpers/routes';

/**
 * Routes that exist on purpose without an OpenAPI entry. Each line is a decision, not a
 * backlog: a route belongs here because no client is meant to call it by reading the spec.
 */
const INTERNAL_ROUTES: Array<{ method: Method; path: string; why: string }> = [
  { method: 'get', path: '/health', why: 'legacy alias of /up, kept for the old pm2 health check' },
  {
    method: 'post',
    path: '/self-hosted/ping',
    why: 'install telemetry an instance sends to the maintainer, not a client API',
  },
  {
    method: 'get',
    path: '/self-hosted/subscription',
    why: 'telemetry registry, called by the instances only',
  },
  {
    method: 'get',
    path: '/self-hosted/confirm',
    why: 'the link in a confirmation email, opened by a person',
  },
  { method: 'get', path: '/self-hosted/unsubscribe', why: 'the link in an update email, opened by a person' },
  {
    method: 'post',
    path: '/self-hosted/unsubscribe',
    why: 'one-click unsubscribe (RFC 8058), sent by a mail client',
  },
  {
    method: 'get',
    path: '/self-hosted/subscribers',
    why: "the shop's updates:send script, on our instance only",
  },
  { method: 'get', path: '/config.js', why: 'runtime config of the dashboard bundle, same origin only' },
  {
    method: 'get',
    path: '/',
    why: 'content negotiation: the docs for a markdown reader, the dashboard for a browser',
  },
  { method: 'get', path: '/llms.txt', why: 'the llms.txt of the docs site, served from this origin too' },
  { method: 'post', path: '/sentry-check', why: 'operator smoke test of the error reporting' },
  { method: 'get', path: '/robots.txt', why: 'crawler directive, not an API' },
  { method: 'get', path: '/mcp', why: '302 to /mcp/tools for a browser that follows the MCP URL' },
  { method: 'delete', path: '/mcp', why: '405: the server is stateless, there is no session to end' },
  {
    method: 'get',
    path: '/oauth/request/:id',
    why: 'the consent screen, rendered by the dashboard on the JWT cookie',
  },
  {
    method: 'post',
    path: '/oauth/consent',
    why: 'the consent decision, posted by the dashboard on the JWT cookie',
  },
];

async function spec() {
  const app = express();
  app.use('/openapi.json', cors(), openapiRouter);
  const res = await request(app).get('/openapi.json');
  expect(res.status).toBe(200);
  return res.body as { paths: Record<string, Record<string, unknown>> };
}

function key(method: string, p: string) {
  return `${method.toUpperCase()} ${p}`;
}

describe('the router, read from the source', () => {
  it('finds every mounted controller and the inline handlers', () => {
    const keys = apiRoutes().map((r) => key(r.method, r.path));
    // One route per family, so a broken parser cannot pass with an empty list.
    expect(keys).toContain('POST /translate');
    expect(keys).toContain('GET /translate/:lang');
    expect(keys).toContain('PUT /project/translations/:id');
    expect(keys).toContain('POST /user/setup');
    expect(keys).toContain('PUT /instance/settings');
    expect(keys).toContain('POST /mcp');
    expect(keys).toContain('GET /openapi.json');
    expect(keys).toContain('GET /up');
    expect(keys.length).toBeGreaterThan(40);
  });

  it('lists each internal route exactly once, and every one of them really exists', () => {
    const keys = new Set(apiRoutes().map((r) => key(r.method, r.path)));
    for (const r of INTERNAL_ROUTES) {
      expect(
        keys.has(key(r.method, r.path)),
        `INTERNAL_ROUTES names ${key(r.method, r.path)}, which no controller declares`,
      ).toBe(true);
    }
    const seen = new Set<string>();
    for (const r of INTERNAL_ROUTES) {
      const k = key(r.method, r.path);
      expect(seen.has(k), `${k} is listed twice in INTERNAL_ROUTES`).toBe(false);
      seen.add(k);
    }
  });
});

describe('controllers/openapi.ts describes the router', () => {
  it('has an operation for every route that is not internal', async () => {
    const { paths } = await spec();
    const internal = new Set(INTERNAL_ROUTES.map((r) => key(r.method, r.path)));
    const missing = apiRoutes()
      .filter((r) => !internal.has(key(r.method, r.path)))
      .filter((r) => !paths[r.openapiPath]?.[r.method])
      .map((r) => `${key(r.method, r.openapiPath)}  (${r.source})`);
    expect(
      missing,
      'routes with no OpenAPI operation — describe them in controllers/openapi.ts or list them in INTERNAL_ROUTES',
    ).toEqual([]);
  });

  it('describes no route that the router does not serve', async () => {
    const { paths } = await spec();
    const served = new Set(apiRoutes().map((r) => key(r.method, r.openapiPath)));
    const phantom: string[] = [];
    for (const [p, ops] of Object.entries(paths)) {
      for (const method of Object.keys(ops)) {
        if (!served.has(key(method, p))) phantom.push(key(method, p));
      }
    }
    expect(phantom, 'OpenAPI operations with no route behind them').toEqual([]);
  });
});
