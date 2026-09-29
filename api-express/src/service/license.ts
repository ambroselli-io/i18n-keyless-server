import { createPublicKey, verify } from 'node:crypto';

/**
 * The lifetime licence of an instance.
 *
 * A licence is `ik1.<payload>.<signature>`: a base64url JSON payload naming the buyer,
 * signed with Ed25519 by the shop (i18n-keyless.com holds the private key; see
 * `app-tanstack/src/server/license.ts`). This process holds only the public key below and
 * checks the signature — offline, with no call home, ever. There is nothing to revoke and
 * nothing to renew: the licence is what was bought.
 *
 * Where the key comes from (the environment or the dashboard's settings screen) is
 * `service/instance-settings.ts`, and what it unlocks — a second project, nothing else —
 * is `service/project-creation.ts`. This file only knows whether a string is a licence.
 *
 * Rotating the pair is a support event, not a routine: licences signed by the previous
 * key stop verifying.
 */
export const LICENSE_PUBLIC_KEY = 'MCowBQYDK2VwAyEA9+mqCNHLzY2ysh11yDUvXZU+j6n+HbaWIgiOt6JqIKI=';

const PREFIX = 'ik1';

export interface LicensePayload {
  id: string;
  email: string;
  /** ISO 8601. */
  issued_at: string;
}

export type LicenseVerification = { ok: true; license: LicensePayload } | { ok: false; error: string };

export function verifyLicense(
  key: string | undefined,
  publicKeyBase64 = LICENSE_PUBLIC_KEY,
): LicenseVerification {
  if (!key) return { ok: false, error: 'No licence key' };
  const [prefix, body, signature] = key.trim().split('.');
  if (prefix !== PREFIX || !body || !signature) {
    return { ok: false, error: 'Malformed licence key' };
  }
  const publicKey = createPublicKey({
    key: Buffer.from(publicKeyBase64, 'base64'),
    type: 'spki',
    format: 'der',
  });
  let valid = false;
  try {
    valid = verify(null, Buffer.from(`${prefix}.${body}`), publicKey, Buffer.from(signature, 'base64url'));
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, error: 'Invalid licence signature' };
  try {
    const license = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as LicensePayload;
    if (!license || typeof license.email !== 'string' || typeof license.id !== 'string') {
      return { ok: false, error: 'Malformed licence payload' };
    }
    return { ok: true, license };
  } catch {
    return { ok: false, error: 'Malformed licence payload' };
  }
}

/**
 * Any other message the shop signs with the licence key pair, under its own prefix so a
 * licence is never mistaken for it (and the reverse): `iku1` is a product-update email
 * link (`service/updates.ts`). Same format, same public key.
 */
export function verifySigned<T>(
  prefix: string,
  token: string | undefined,
  publicKeyBase64 = LICENSE_PUBLIC_KEY,
): { ok: true; payload: T } | { ok: false; error: string } {
  if (!token) return { ok: false, error: 'No token' };
  const [tokenPrefix, body, signature] = token.trim().split('.');
  if (tokenPrefix !== prefix || !body || !signature) return { ok: false, error: 'Malformed token' };
  const publicKey = createPublicKey({
    key: Buffer.from(publicKeyBase64, 'base64'),
    type: 'spki',
    format: 'der',
  });
  let valid = false;
  try {
    valid = verify(null, Buffer.from(`${prefix}.${body}`), publicKey, Buffer.from(signature, 'base64url'));
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, error: 'Invalid signature' };
  try {
    return { ok: true, payload: JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T };
  } catch {
    return { ok: false, error: 'Malformed payload' };
  }
}
