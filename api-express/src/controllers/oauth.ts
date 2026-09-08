import express from 'express';
import passport from 'passport';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { catchErrors } from '~/middlewares/errors';
import type { RequestWithUser } from '~/types/request';
import { appUrl } from '~/service/instance-settings';
import {
  approveAuthorizationRequest,
  denyAuthorizationRequest,
  describeAuthorizationRequest,
  oauthProvider,
  SCOPES,
} from '~/service/oauth-provider';

/**
 * Where this API lives, as the OAuth issuer: the instance's public URL, which is a setting
 * (`service/instance-settings.ts`) — hence functions, read per request, not constants
 * frozen at import.
 */
export function issuerUrl(): URL {
  return new URL(appUrl());
}
export function mcpUrl(): URL {
  return new URL('/mcp', issuerUrl());
}

/**
 * The protocol endpoints, straight from the SDK: `/authorize`, `/token`, `/register`,
 * `/revoke`, `/.well-known/oauth-authorization-server` and
 * `/.well-known/oauth-protected-resource/mcp`. Mounted at the application root — the
 * well-known paths are absolute by definition.
 *
 * The SDK bakes the issuer into the router, so the router is rebuilt when the URL changes
 * (an admin saving the settings) and reused otherwise.
 */
let protocolRouter: { issuer: string; handler: express.RequestHandler } | null = null;

export const oauthProtocolRouter: express.RequestHandler = (req, res, next) => {
  const issuer = issuerUrl();
  let current = protocolRouter;
  if (current?.issuer !== issuer.href) {
    current = {
      issuer: issuer.href,
      handler: mcpAuthRouter({
        provider: oauthProvider,
        issuerUrl: issuer,
        resourceServerUrl: mcpUrl(),
        resourceName: 'i18n-keyless',
        scopesSupported: [...SCOPES],
        serviceDocumentationUrl: new URL('https://docs.i18n-keyless.com/docs/guides/mcp'),
      }),
    };
    protocolRouter = current;
  }
  current.handler(req, res, next);
};

/**
 * The consent page's two calls (see MCP_PLAN.md, "API contract for the consent screen").
 * They ride the dashboard's JWT cookie, so this router takes the restricted CORS.
 */
const router: express.Router = express.Router();

const requestLimiter = rateLimit({
  windowMs: 10 * 1000,
  limit: 30,
  message: { ok: false, error: 'Too many requests, please try again later.', error_code: 'RATE_LIMITED' },
  statusCode: 429,
  standardHeaders: 'draft-7',
  legacyHeaders: true,
});

router.get(
  '/request/:id',
  requestLimiter,
  catchErrors(async (req: express.Request, res: express.Response) => {
    const description = await describeAuthorizationRequest(req.params.id as string);
    if (!description) {
      res.status(404).send({ ok: false, error: 'Request not found or expired', data: null, message: '' });
      return;
    }
    res.status(200).send({ ok: true, data: description, error: '', message: '' });
  }),
);

const consentSchema = z.object({
  request_id: z.string().min(1),
  api_key: z.string().min(1),
  approve: z.boolean(),
});

router.post(
  '/consent',
  requestLimiter,
  passport.authenticate('user', { session: false, failWithError: true }),
  catchErrors(async (req: RequestWithUser, res: express.Response) => {
    const parsed = consentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).send({ ok: false, error: 'Invalid request body', data: null, message: '' });
      return;
    }
    const { request_id, api_key, approve } = parsed.data;
    const decision = approve
      ? await approveAuthorizationRequest({
          requestId: request_id,
          userEmail: req.user!.email,
          apiKey: api_key,
        })
      : await denyAuthorizationRequest(request_id);
    if (!decision.ok) {
      res.status(decision.status).send({ ok: false, error: decision.error, data: null, message: '' });
      return;
    }
    res.status(200).send({ ok: true, data: { redirect_url: decision.redirect_url }, error: '', message: '' });
  }),
);

export default router;
