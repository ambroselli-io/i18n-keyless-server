import { vi, beforeEach, afterAll } from 'vitest';
import prisma from '~/prisma';
import { truncateAll } from './db';

// POSTGRES_URL / NODE_ENV / MISTRAL_API_KEY are injected by vitest.config.ts `test.env`,
// which applies before any module here is evaluated.

// Sentry would open network handles and keep the process alive.
vi.mock('@sentry/node', () => {
  const noop = () => undefined;
  return {
    init: noop,
    setUser: noop,
    setTag: noop,
    captureException: noop,
    captureMessage: noop,
    Handlers: {
      requestHandler: () => (_req: unknown, _res: unknown, next: () => void) => next(),
      tracingHandler: () => (_req: unknown, _res: unknown, next: () => void) => next(),
      errorHandler: () => (err: unknown, _req: unknown, _res: unknown, next: (e?: unknown) => void) =>
        next(err),
    },
  };
});

// The real limiter allows 100 requests / 10s per IP; the suite exceeds that and would
// start asserting against 429s instead of behaviour.
vi.mock('express-rate-limit', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  default: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await prisma.$disconnect();
});
