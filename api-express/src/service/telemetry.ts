import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { ENVIRONMENT } from '~/config';
import { aiConfig, dataDir, getSetting } from '~/service/instance-settings';
import packageJson from '../../package.json';

/**
 * What a self-hosted instance tells the maintainer, and nothing more:
 *
 * - at each boot, a ping: a random install id, the version, how it is installed (ONCE,
 *   Docker, Kubernetes…), the database kind, the AI provider's name (never the key), the
 *   CPU architecture and the Node version. The receiver adds the country from the IP and
 *   does not keep the IP. `TELEMETRY=off` stops the boot ping.
 * - the product-update email, only when an admin gives one in `/settings` — an explicit
 *   opt-in, confirmed by a link (double opt-in), sent with every later ping so the latest
 *   row of an install is its state. It goes even with `TELEMETRY=off`: the admin asked.
 *
 * The receiver is `controllers/self-hosted.ts`, on the maintainer's instance.
 */

export type SubscriptionStatus = 'none' | 'pending' | 'confirmed';

const development = ENVIRONMENT === 'development' || ENVIRONMENT === 'test';

/** The maintainer's instance, which records the pings. */
export function telemetryUrl(): string {
  return (
    process.env.TELEMETRY_URL || (development ? 'http://localhost:1800' : 'https://api.i18n-keyless.com')
  );
}

/** The shop, which sends the confirmation email (the product sends none). */
export function shopUrl(): string {
  return process.env.SHOP_URL || (development ? 'http://localhost:1804' : 'https://i18n-keyless.com');
}

/** Random, made once, kept on the volume: the same install across restarts and upgrades. */
export function installId(): string {
  const path = resolve(dataDir(), '.install-id');
  if (existsSync(path)) {
    const id = readFileSync(path, 'utf8').trim();
    if (id) return id;
  }
  const id = randomUUID();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, id);
  return id;
}

/** The version of the image, or of the package outside it. */
export function productVersion(): string {
  try {
    return readFileSync('/app/.image-version', 'utf8').trim() || packageJson.version;
  } catch {
    return packageJson.version;
  }
}

/** True inside the published image: the only place a boot ping is sent from. */
export function runningInImage(): boolean {
  return existsSync('/app/.image-version');
}

/**
 * How the container was started, as far as it can tell from inside. ONCE always passes
 * `SECRET_KEY_BASE` and the VAPID pair; `docker run` and `docker compose` look the same.
 */
export function installMethod(env = process.env, exists = existsSync): string {
  if (env.SECRET_KEY_BASE && (env.VAPID_PUBLIC_KEY || env.VAPID_PRIVATE_KEY)) return 'once';
  if (env.KUBERNETES_SERVICE_HOST) return 'kubernetes';
  if (exists('/run/.containerenv')) return 'podman';
  if (exists('/.dockerenv')) return 'docker';
  return 'other';
}

export function databaseKind(url = process.env.DATABASE_URL || process.env.POSTGRES_URL || ''): string {
  if (url.startsWith('file:')) return 'sqlite';
  if (url.startsWith('postgres')) return 'postgres';
  return 'other';
}

export function pingPayload(): Record<string, string | null> {
  const telemetry = process.env.TELEMETRY !== 'off';
  return {
    install_id: installId(),
    version: productVersion(),
    email: getSetting('updates_email') ?? null,
    ...(telemetry
      ? {
          install_method: installMethod(),
          database: databaseKind(),
          ai_provider: aiConfig().provider,
          arch: process.arch,
          node_version: process.version,
        }
      : {}),
  };
}

/** One ping. Never throws: a failed ping must never fail anything else. */
export async function sendPing(): Promise<SubscriptionStatus | null> {
  try {
    const res = await fetch(`${telemetryUrl()}/self-hosted/ping`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pingPayload()),
      signal: AbortSignal.timeout(5000),
    });
    const body = (await res.json()) as { ok: boolean; data?: { subscription?: SubscriptionStatus } };
    return body.data?.subscription ?? null;
  } catch {
    return null;
  }
}

/** At boot, from the image only, unless `TELEMETRY=off`. */
export function bootPing(): void {
  if (!runningInImage() || process.env.TELEMETRY === 'off') return;
  void sendPing();
}

/** Asks the shop to send the confirmation link. */
export async function requestConfirmation(
  email: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch(`${shopUrl()}/api/updates/subscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, install_id: installId() }),
      signal: AbortSignal.timeout(10000),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !body.ok) return { ok: false, error: body.error || `HTTP ${res.status}` };
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Where the subscription stands, as the maintainer's instance recorded it; null when unreachable. */
export async function subscriptionStatus(): Promise<SubscriptionStatus | null> {
  try {
    const res = await fetch(
      `${telemetryUrl()}/self-hosted/subscription?install_id=${encodeURIComponent(installId())}`,
      { signal: AbortSignal.timeout(3000) },
    );
    const body = (await res.json()) as { ok: boolean; data?: { subscription?: SubscriptionStatus } };
    return body.data?.subscription ?? null;
  } catch {
    return null;
  }
}
