import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import cors from 'cors';
import { catchErrors, notFound, sendError } from '~/middlewares/errors';
import openapiRouter from '~/controllers/openapi';
import { rootMarkdown } from '~/middlewares/markdown-root';
import type { CustomError } from '~/types/error';

/**
 * A minimal Express app that mimics the real index.ts middleware chain: a few routes, the
 * notFound catch-all, then the error handler.
 */
function agentApp() {
  const app = express();
  app.use(express.json());

  app.get('/up', (_req, res) => res.status(200).send('OK'));
  app.use('/openapi.json', cors(), openapiRouter);

  // The REAL root handler, not a retyped copy of it. A copy here is how the `301` to the
  // docs site reached production: this file passed while the root was broken for every
  // browser. `root-content-negotiation.test.ts` owns the rule itself.
  app.get(
    '/',
    rootMarkdown(async () => ({ text: '# i18n-keyless\n' })),
  );
  app.get('/', (_req, res) => {
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.status(200).send('<!doctype html><title>dashboard</title>');
  });

  // A route that throws an exposed error, like the real product.
  app.get(
    '/error-exposed',
    catchErrors(async (_req, _res) => {
      const err = new Error('This project is paused') as CustomError;
      err.status = 403;
      err.expose = true;
      err.errorCode = 'PROJECT_PAUSED';
      throw err;
    }),
  );

  // A route that throws an internal error.
  app.get(
    '/error-internal',
    catchErrors(async () => {
      throw new Error('kaboom');
    }),
  );

  app.use(notFound);
  app.use(sendError);
  return app;
}

// ---- 404 handler ----

describe('agent-friendly 404', () => {
  it('returns 404 JSON with error_code and hint for unknown API paths', async () => {
    const res = await request(agentApp()).get('/no-such-path').set('Accept', 'application/json');
    expect(res.status).toBe(404);
    expect(res.body.ok).toBe(false);
    expect(res.body.error_code).toBe('NOT_FOUND');
    expect(res.body.hint).toContain('/openapi.json');
    expect(res.body.hint).toContain('llms.txt');
  });

  it('defaults to JSON when Accept is */*', async () => {
    const res = await request(agentApp()).get('/no-such-path');
    expect(res.status).toBe(404);
    expect(res.body.error_code).toBe('NOT_FOUND');
  });

  it('returns 404 as text/markdown when the client asks for it', async () => {
    const res = await request(agentApp()).get('/no-such-path').set('Accept', 'text/markdown');
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toContain('text/markdown');
    expect(res.text).toContain('# 404');
    expect(res.text).toContain('/openapi.json');
    expect(res.text).toContain('llms.txt');
  });

  it('includes Vary: Accept on the markdown 404', async () => {
    const res = await request(agentApp()).get('/no-such-path').set('Accept', 'text/markdown');
    expect(res.headers['vary']).toContain('Accept');
  });
});

// ---- JSON error responses ----

describe('structured JSON error responses', () => {
  it('includes error_code in exposed errors', async () => {
    const res = await request(agentApp()).get('/error-exposed');
    expect(res.status).toBe(403);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toBe('This project is paused');
    expect(res.body.error_code).toBe('PROJECT_PAUSED');
  });

  it('returns error_code SERVER_ERROR for unhandled errors', async () => {
    const res = await request(agentApp()).get('/error-internal');
    expect(res.status).toBe(500);
    expect(res.body.ok).toBe(false);
    expect(res.body.error_code).toBe('SERVER_ERROR');
    expect(res.body.error).not.toContain('kaboom');
  });
});

// ---- OpenAPI spec ----

describe('GET /openapi.json', () => {
  it('returns a valid OpenAPI 3.1 spec', async () => {
    const res = await request(agentApp()).get('/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.1.0');
    expect(res.body.info.title).toContain('i18n-keyless');
  });

  it('declares OAuth scopes in securitySchemes', async () => {
    const res = await request(agentApp()).get('/openapi.json');
    const oauth = res.body.components?.securitySchemes?.oauth2;
    expect(oauth).toBeDefined();
    expect(oauth.type).toBe('oauth2');
    const scopes = oauth.flows.authorizationCode.scopes;
    expect(scopes['i18n:read']).toBeDefined();
    expect(scopes['i18n:write']).toBeDefined();
    expect(scopes['i18n:account']).toBeDefined();
  });

  it('has operationIds on all operations', async () => {
    const res = await request(agentApp()).get('/openapi.json');
    const paths = res.body.paths;
    for (const [path, methods] of Object.entries(paths)) {
      for (const [method, op] of Object.entries(methods as Record<string, any>)) {
        expect(op.operationId, `${method.toUpperCase()} ${path}`).toBeTruthy();
      }
    }
  });

  it('describes the MCP endpoint', async () => {
    const res = await request(agentApp()).get('/openapi.json');
    expect(res.body.paths['/mcp']?.post?.operationId).toBe('mcpEndpoint');
  });

  it('has Cache-Control header', async () => {
    const res = await request(agentApp()).get('/openapi.json');
    expect(res.headers['cache-control']).toContain('max-age=3600');
  });
});

// ---- Markdown content negotiation ----

describe('markdown content negotiation', () => {
  it('returns markdown on the root when Accept: text/markdown', async () => {
    const res = await request(agentApp()).get('/').set('Accept', 'text/markdown');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/markdown');
    expect(res.headers['vary']).toContain('Accept');
  });

  // The regression: a browser sends `*/*;q=0.8`, which matches text/markdown. Checking
  // `accepts('text/markdown')` alone therefore hijacked the dashboard for every real user.
  it('serves the dashboard on the root for a browser Accept header', async () => {
    const res = await request(agentApp())
      .get('/')
      .set('Accept', 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
  });

  it('serves the dashboard on the root for a wildcard Accept header', async () => {
    const res = await request(agentApp()).get('/').set('Accept', '*/*');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
  });
});
