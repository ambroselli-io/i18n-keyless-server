import * as Sentry from '@sentry/react';

/**
 * Error reports of the dashboard. The DSN comes from `GET /instance` at runtime — the
 * maintainer's by default on every instance, the operator's own, or null when they set
 * `SENTRY_KEY=off` — so one static build serves every instance.
 */
let started = false;

export function startSentry(dsn: string | null | undefined) {
  if (started || !dsn || !import.meta.env.PROD) return;
  started = true;
  Sentry.init({
    dsn,
    environment: `dashboard-${window.location.hostname}`,
    maxValueLength: 10000,
    normalizeDepth: 10,
    tracesSampleRate: 0.05,
    ignoreErrors: [
      'Network request failed',
      'NetworkError',
      'AbortError: The operation was aborted',
      'TypeError: cancelled',
    ],
  });
}

export function capture(error: unknown, context?: Record<string, unknown>) {
  if (!started) {
    console.error(error, context);
    return;
  }
  if (error instanceof Error) Sentry.captureException(error, { extra: context });
  else Sentry.captureMessage(String(error), { extra: context });
}
