import * as Sentry from '@sentry/node';
import type express from 'express';
import prisma from '~/prisma';
import type { CustomError } from '~/types/error';
import type { RequestWithTranslationApiKey } from '~/types/request';

/** A 401 that `sendError` reports without paging Sentry. */
function unauthorized(message: string) {
  const error = new Error(message) as CustomError;
  error.status = 401;
  return error;
}

const DEMO_TOKEN = 'demo-i18nkeyless';
const DEMO_ALLOWED_ORIGINS = [
  '*.local.webcontainer.io',
  '*.local-credentialless.webcontainer.io',
  'https://stackblitz.com/edit/vitejs-vite-ttaib9fx',
];

function isOriginAllowed(origin: string | undefined, patterns: string[]): boolean {
  if (!origin) return false;
  return patterns.some((pattern) =>
    pattern.startsWith('*.') ? origin.endsWith(pattern.slice(2)) : origin === pattern,
  );
}

export async function withBearerToken(
  req: express.Request,
  _res: express.Response,
  next: express.NextFunction,
) {
  try {
    // `split(' ')[1]` is undefined when the header carries no space — guard before it
    // reaches Prisma, which would reject and (unwrapped) leave the request hanging.
    const bearerToken = req.headers.authorization?.split(' ')[1];
    if (!bearerToken) {
      next(unauthorized('Missing bearer token'));
      return;
    }

    if (bearerToken === DEMO_TOKEN && !isOriginAllowed(req.headers.origin, DEMO_ALLOWED_ORIGINS)) {
      next(unauthorized('Invalid origin'));
      return;
    }

    const apiKeyInfos = await prisma.translationsApiKeys.findUnique({
      where: { key: bearerToken },
    });
    if (!apiKeyInfos) {
      next(unauthorized('Translations API key not existing'));
      return;
    }
    if (!apiKeyInfos.activated_at) {
      next(unauthorized('Translations API key not activated'));
      return;
    }
    if (apiKeyInfos.deactivated_at) {
      next(unauthorized('Translations API key deactivated'));
      return;
    }

    Sentry.setUser({ id: apiKeyInfos.key });
    (req as unknown as RequestWithTranslationApiKey).apiKeyInfos = apiKeyInfos;
    next();
  } catch (error) {
    next(error);
  }
}
