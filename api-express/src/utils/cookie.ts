import { appUrl } from '~/service/instance-settings';

export const JWT_MAX_AGE = 60 * 60 * 24 * 365 * 10; // 10 years in seconds
export const COOKIE_MAX_AGE = JWT_MAX_AGE * 1000;

/**
 * The API and the dashboard share one origin, so the cookie needs no domain. `secure`
 * follows the scheme the instance is served on: a self-hosted box on a LAN may be plain
 * http, and a secure cookie would never come back. In development the dashboard's Vite
 * server proxies the API, so it is same-origin there too. Read per call: the URL is a
 * setting, and it is learnt from the very request that creates the first account.
 */
function base() {
  return {
    httpOnly: true,
    secure: appUrl().startsWith('https://'),
    sameSite: 'lax' as const,
  };
}

export function cookieOptions() {
  return { maxAge: COOKIE_MAX_AGE, ...base() };
}

export function logoutCookieOptions() {
  return base();
}
