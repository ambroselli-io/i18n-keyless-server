import { type CustomError } from '~/types/error';
import { capture } from '../third-parties/sentry.js';
import type express from 'express';
import type { RequestWithTranslationApiKey } from '~/types/request';

type MiddlewareFn<T extends express.Request> = (
  req: T,
  res: express.Response,
  next: express.NextFunction,
) => Promise<void> | void;

function catchErrors<T extends express.Request>(fn: MiddlewareFn<T>) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    Promise.resolve(fn(req as T, res, next)).catch(next);
  };
}

const NOT_FOUND_MARKDOWN = `# 404 — Not Found

This path does not exist on this i18n-keyless instance.

## Where to look next

- **API documentation (OpenAPI):** \`/openapi.json\`
- **LLM-readable docs:** \`https://docs.i18n-keyless.com/llms.txt\`
- **MCP server:** \`POST /mcp\` (OAuth 2.1, Streamable HTTP)
- **OAuth metadata:** \`/.well-known/oauth-authorization-server\`
- **Health check:** \`GET /up\`
- **Documentation site:** \`https://docs.i18n-keyless.com\`
`;

const notFound = (
  req: express.Request | RequestWithTranslationApiKey,
  res: express.Response,
  _next: express.NextFunction,
) => {
  res.status(404);
  const preferred = req.accepts(['application/json', 'text/markdown']);
  if (preferred === 'text/markdown') {
    res.set('Content-Type', 'text/markdown; charset=utf-8');
    res.set('Vary', 'Accept');
    res.send(NOT_FOUND_MARKDOWN);
    return;
  }
  res.set('Vary', 'Accept');
  res.json({
    ok: false,
    error: 'Not found',
    error_code: 'NOT_FOUND',
    path: req.originalUrl,
    hint: 'See /openapi.json for the API surface, or https://docs.i18n-keyless.com/llms.txt for LLM-readable documentation.',
  });
};

const sendError = (
  err: CustomError,
  req: express.Request | RequestWithTranslationApiKey,
  res: express.Response,
  _next: express.NextFunction,
) => {
  const { body, query, params, route, method, originalUrl, headers } = req;
  const { auth, version, appbuild, appdevice, unique_id } = headers;
  if (err.status === 401) {
    console.log(err.status, 'Unauthorized');
  } else if (err.expose) {
    console.log(err.status, err.message);
  } else {
    capture(err, {
      extra: {
        body,
        query,
        params,
        route,
        method,
        originalUrl,
        version,
        appbuild,
        appdevice,
        auth,
        headers,
        unique_id,
      },
      user: (req as RequestWithTranslationApiKey).user,
    });
  }

  if (err.expose) {
    return res.status(err.status ?? 400).send({
      ok: false,
      error: err.message,
      error_code: err.errorCode ?? 'BAD_REQUEST',
      data: null,
      message: '',
    });
  }

  return res.status(err.status ?? 500).send({
    ok: false,
    error: 'An internal error occurred. The technical team has been notified.',
    error_code: 'SERVER_ERROR',
  });
};

export { catchErrors, notFound, sendError };
