import { isIP } from 'node:net';
import type { SelfHostedPing } from '@prisma/client';
import { verifySigned } from '~/service/license';
import type { SubscriptionStatus } from '~/service/telemetry';

/**
 * The maintainer's side of the self-hosted registry (`controllers/self-hosted.ts`).
 */

/** What the shop signs into a confirmation or an unsubscribe link (`app-tanstack/src/server/updates.ts`). */
export interface UpdatesTokenPayload {
  purpose: 'confirm' | 'unsubscribe';
  email: string;
  install_id: string;
  /** ISO 8601. */
  issued_at: string;
}

export const UPDATES_TOKEN_PREFIX = 'iku1';
const CONFIRM_TTL_MS = 7 * 24 * 3600 * 1000;

export function verifyUpdatesToken(
  token: unknown,
  purpose: UpdatesTokenPayload['purpose'],
  publicKeyBase64?: string,
): { ok: true; payload: UpdatesTokenPayload } | { ok: false; error: string } {
  const verified = verifySigned<UpdatesTokenPayload>(
    UPDATES_TOKEN_PREFIX,
    typeof token === 'string' ? token : undefined,
    publicKeyBase64,
  );
  if (!verified.ok) return verified;
  const { payload } = verified;
  if (payload.purpose !== purpose || !payload.email || !payload.install_id) {
    return { ok: false, error: 'Wrong link' };
  }
  // A confirmation link is for now; an unsubscribe link must work forever.
  if (purpose === 'confirm' && Date.now() - Date.parse(payload.issued_at) > CONFIRM_TTL_MS) {
    return { ok: false, error: 'This link expired' };
  }
  return { ok: true, payload };
}

export function statusOf(row: Pick<SelfHostedPing, 'email' | 'email_confirmed_at'>): SubscriptionStatus {
  if (!row.email) return 'none';
  return row.email_confirmed_at ? 'confirmed' : 'pending';
}

function isPrivate(ip: string): boolean {
  return (
    /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) ||
    ip === '::1' ||
    /^f[cd]/i.test(ip) ||
    /^fe80/i.test(ip)
  );
}

/**
 * The country of an IP (ISO 3166-1 alpha-2), from country.is — free, no key. The IP goes
 * to that service and is not stored here. Null when unknown; never throws.
 */
export async function countryOf(rawIp: string | undefined): Promise<string | null> {
  const ip = rawIp?.replace(/^::ffff:/, '');
  if (!ip || !isIP(ip) || isPrivate(ip)) return null;
  try {
    const res = await fetch(`https://api.country.is/${encodeURIComponent(ip)}`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { country?: string };
    return typeof body.country === 'string' && /^[A-Z]{2}$/.test(body.country) ? body.country : null;
  } catch {
    return null;
  }
}
