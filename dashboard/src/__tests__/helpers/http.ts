import { vi } from 'vitest';

/**
 * A recording stub for `globalThis.fetch`.
 *
 * The tests mock the network, never `services/api.ts`. That choice is what makes them
 * survive the move to TanStack Start: a test that mocks the API module asserts that some
 * function was called, which is a fact about today's code. A test that mocks `fetch`
 * asserts which HTTP request the dashboard actually sends, which is a fact about the
 * product and stays true whichever router or data layer sits above it.
 *
 * Requests are matched and recorded by `pathname` alone: `services/api.ts` sends relative
 * URLs, the API being the origin that serves the dashboard.
 */

export interface RecordedRequest {
  method: string;
  pathname: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
}

type Responder = (request: RecordedRequest) => unknown | Promise<unknown>;

/** A promise the test resolves when it chooses, to hold a request in flight. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

interface Route {
  method: string;
  pathname: string | RegExp;
  responder: Responder;
  status: number;
  /** When set, sent verbatim instead of JSON. See `mockMalformedJson`. */
  rawBody?: string;
}

const routes: Route[] = [];

/** Every request the code under test sent since the last reset, in order. */
export const requests: RecordedRequest[] = [];

export function resetHttp() {
  routes.length = 0;
  requests.length = 0;
  installFetch();
}

/**
 * Answer `METHOD pathname` with `body`.
 *
 * `body` is returned as JSON. Pass a function to compute the answer from the request, for
 * example to echo a field back. Later registrations win, so a test can override a default
 * set up by its `beforeEach`.
 */
export function mockRoute(
  method: string,
  pathname: string | RegExp,
  body: unknown | Responder,
  status = 200,
) {
  const responder: Responder = typeof body === 'function' ? (body as Responder) : () => body;
  routes.unshift({ method: method.toUpperCase(), pathname, responder, status });
}

/**
 * Answer with a body that is not JSON, the way a proxy error page or an HTML 502 does.
 *
 * `services/api.ts` calls `response.json()` inside a try, and on failure falls through to
 * returning the raw `Response` — which no caller expects. This is how that path is reached.
 */
export function mockMalformedJson(method: string, pathname: string | RegExp, body = '<html>502</html>') {
  routes.unshift({
    method: method.toUpperCase(),
    pathname,
    responder: () => RAW_BODY,
    status: 502,
    rawBody: body,
  });
}

/** Sentinel telling the fetch stub to send `rawBody` verbatim instead of JSON. */
const RAW_BODY = Symbol('raw-body');

/** Make `METHOD pathname` reject at the transport level, the way an offline browser does. */
export function mockNetworkFailure(method: string, pathname: string | RegExp) {
  routes.unshift({
    method: method.toUpperCase(),
    pathname,
    responder: () => {
      throw new TypeError('Failed to fetch');
    },
    status: 0,
  });
}

/** All recorded requests for `METHOD pathname`, in order. */
export function requestsFor(method: string, pathname: string): RecordedRequest[] {
  return requests.filter((r) => r.method === method.toUpperCase() && r.pathname === pathname);
}

function matches(route: Route, method: string, pathname: string) {
  if (route.method !== method) return false;
  return typeof route.pathname === 'string' ? route.pathname === pathname : route.pathname.test(pathname);
}

function installFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      // The dashboard's requests are relative (same origin as the API that serves it), so
      // a base is needed to parse them; it never shows in `pathname`.
      const url = new URL(String(input), 'http://localhost');
      const method = (init?.method ?? 'GET').toUpperCase();

      const recorded: RecordedRequest = {
        method,
        pathname: url.pathname,
        query: Object.fromEntries(url.searchParams.entries()),
        headers: normaliseHeaders(init?.headers),
        body: parseBody(init?.body),
      };
      requests.push(recorded);

      const route = routes.find((r) => matches(r, method, url.pathname));
      if (!route) {
        // Loud on purpose. A silent 404 here would surface much later as an unexplained
        // empty list, and the test author would be debugging the component instead.
        throw new Error(
          `Unmocked request: ${method} ${url.pathname}. ` +
            `Register it with mockRoute('${method}', '${url.pathname}', ...).`,
        );
      }

      // Awaited so a responder can return a promise the test resolves by hand, which is how
      // the in-flight states ("Signing in...", "Loading projects...") are exercised.
      const payload = await route.responder(recorded);
      if (payload === RAW_BODY) {
        return new Response(route.rawBody, {
          status: route.status,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      return new Response(JSON.stringify(payload ?? null), {
        status: route.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
}

function normaliseHeaders(headers: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  // Header names are case-insensitive over the wire, so lower-case them once here and let
  // the assertions read `headers.version` without caring how the caller spelled it.
  new Headers(headers).forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

function parseBody(body: BodyInit | null | undefined): unknown {
  if (typeof body !== 'string') return undefined;
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}
