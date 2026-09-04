import type express from 'express';
import { createHash } from 'node:crypto';
import prisma from '~/prisma';
import { RequestWithTranslationApiKey, RequestWithTranslationApiKeyAndUniqueId } from '~/types/request';
import { SECRET } from '~/config';

type Route = 'translate' | 'translations' | 'all-translations';

/**
 * What the calling SDK is at RUNTIME, from the `sdk` header (i18n-keyless >= 3.2.0).
 *
 * A device and a server are counted differently, because only one of them can be counted
 * from the outside:
 *
 * - `react-client` — a browser or a React Native app. Behind NAT and roaming, the source
 *   IP is meaningless, so the SDK persists its own id and sends it as `unique_id`.
 * - `react-server` / `node` — a server. It sends NO id: any id a server invented would be
 *   wrong in one direction or the other (fresh per boot inflates the count, pinned across a
 *   fleet collapses it), so we count the source connection, which the client cannot shape.
 *
 * An SDK older than 3.2.0 sends no `sdk` header. Those are, in practice, all React Native
 * and browser installs, so a missing header means `react-client`.
 */
type SdkRuntime = 'device' | 'server';

/**
 * `node`, `laravel`, `rails`, `python`, `go` and every label ending in `-server` (`react-server`,
 * `vue-server`, `angular-server`, `swift-server`, `kotlin-server`) are servers. Everything else
 * (`react-client`, `vue-client`, `angular-client`, `browser`, `flutter`, `swift-client`,
 * `kotlin-client`, an absent header, a typo) is a device. The
 * vocabulary is documented in i18n-keyless-lib/docs/PROTOCOL.md, section 10.1.
 */
export function isServerRuntime(sdk: string | undefined): boolean {
  return (
    sdk === 'node' ||
    sdk === 'laravel' ||
    sdk === 'rails' ||
    sdk === 'python' ||
    sdk === 'go' ||
    (typeof sdk === 'string' && sdk.endsWith('-server'))
  );
}

function sdkRuntime(req: express.Request): SdkRuntime {
  return isServerRuntime(req.headers.sdk as string | undefined) ? 'server' : 'device';
}

/**
 * The counting key for a server: its source connection, scoped to the API key so two
 * customers behind one address stay apart.
 *
 * `trust proxy` is set to 1 for Cloudflare, so `req.ip` is the real client address. IPv6 is
 * bucketed to its /64: a single machine routinely rotates addresses inside its own prefix,
 * and counting each one would bill one server as many.
 *
 * The address is hashed with the server secret rather than stored. We need it to be stable
 * and comparable, never readable — an IP is personal data, and this table is analytics.
 */
function serverKey(req: express.Request, apiKey: string): string {
  const ip = req.ip || 'unknown';
  const bucket = ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;
  const digest = createHash('sha256').update(`${SECRET}|${apiKey}|${bucket}`).digest('base64url');
  return `srv_${digest.slice(0, 22)}`;
}

/**
 * The counting key for a device that sent no id.
 *
 * This used to mint a fresh nanoid, which meant one brand-new billed "user" per request:
 * the id was never echoed back on the POST routes, so no client could ever reuse it. One
 * project reported 5,517 monthly active users for under 500 real ones, 41,077 of its
 * 41,371 ids having made exactly one request.
 *
 * Every unidentified device now shares one row per API key. It undercounts — a whole
 * install base can collapse into a single user — which is the right way to be wrong: we
 * never bill for users we cannot prove. i18n-keyless >= 3.2.0 persists its own id before
 * its first request and stops landing here, but the installs already on phones will keep
 * arriving here for months, and only this line protects them.
 *
 * An SDK older than 3.2.0 will adopt this key from a GET body and then send it forever, so
 * that customer's whole pre-3.2.0 install base counts as one user until it upgrades. That
 * is accepted: it only ever undercounts, and it disappears as installs update.
 */
function anonymousKey(apiKey: string): string {
  return `anon_${apiKey}`;
}

/**
 * Usage counting happens in memory and is flushed to Postgres every FLUSH_INTERVAL_MS.
 *
 * The previous version wrote one Usage row per request — a database write on the hottest
 * path (reads included), and the first thing to fall over under load. The request path now
 * only increments a Map entry; the flusher upserts the accumulated counts in the background.
 * Losing up to one interval of analytics on a crash is an accepted trade.
 */
const FLUSH_INTERVAL_MS = 30 * 1000;

type PendingUsage = {
  translations_api_key: string;
  translate_req: number;
  translations_req: number;
};

const buffer = new Map<string, PendingUsage>();

export async function flushUsage(): Promise<void> {
  if (buffer.size === 0) return;
  // Snapshot-and-clear first: increments arriving during the flush land in a fresh buffer
  // and are written next time, never lost, never double-counted.
  const entries = [...buffer.entries()];
  buffer.clear();
  for (const [unique_id, usage] of entries) {
    try {
      await prisma.usage.upsert({
        where: { unique_id },
        create: {
          unique_id,
          translations_api_key: usage.translations_api_key,
          translate_req: usage.translate_req,
          translations_req: usage.translations_req,
        },
        update: {
          translate_req: { increment: usage.translate_req },
          translations_req: { increment: usage.translations_req },
        },
      });
    } catch (error) {
      // analytics must never break anything — not even its own flush loop
      console.error('usage flush error', error, unique_id);
    }
  }
}

// The interval keeps its .unref() so it never holds the process open (tests, shutdown).
// Tests call flushUsage() directly instead of waiting 30s.
if (process.env.NODE_ENV !== 'test') {
  setInterval(() => {
    flushUsage().catch((error) => console.error('usage flush error', error));
  }, FLUSH_INTERVAL_MS).unref();
  // Best effort on shutdown (PM2 sends SIGINT/SIGTERM before killing).
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      flushUsage().finally(() => process.kill(process.pid, signal));
    });
  }
}

const userCount =
  (route: Route) =>
  (
    req: RequestWithTranslationApiKey | express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => {
    if (!('apiKeyInfos' in req)) {
      next(new Error('Missing apiKeyInfos'));
      return;
    }

    const apiKey = req.apiKeyInfos.key;
    const runtime = sdkRuntime(req);
    // A server is counted by its connection; a device by the id it persists; a device that
    // sends none, by one shared row per API key rather than a new user per request.
    const unique_id =
      runtime === 'device'
        ? (req.headers.unique_id as string) || anonymousKey(apiKey)
        : serverKey(req, apiKey);
    (req as unknown as RequestWithTranslationApiKeyAndUniqueId).unique_id = unique_id;

    const entry = buffer.get(unique_id) ?? {
      translations_api_key: apiKey,
      translate_req: 0,
      translations_req: 0,
    };
    if (route === 'translate') entry.translate_req += 1;
    else entry.translations_req += 1;
    buffer.set(unique_id, entry);

    next();
  };

export default userCount;
