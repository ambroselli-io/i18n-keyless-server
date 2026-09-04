import { describe, expect, it, beforeEach, vi } from 'vitest';
import { mockRoute, mockMalformedJson, mockNetworkFailure, requests } from '@app/__tests__/helpers/http';

/** A fresh module per test, so no test leaks state into the singleton the next one reads. */
async function loadApi() {
  vi.resetModules();
  return (await import('@app/services/api')).default;
}

describe('services/api host', () => {
  it('sends relative requests: the API is the origin that serves the dashboard', async () => {
    const API = await loadApi();
    expect(API.host).toBe('');
    expect(API.getUrl('/project', { key: 'abc' })).toBe('/project?key=abc');
  });
});

describe('services/api request building', () => {
  let API: Awaited<ReturnType<typeof loadApi>>;

  beforeEach(async () => {
    API = await loadApi();
  });

  it('puts the path on the host and the query in the search string', async () => {
    mockRoute('GET', '/project/translations', { ok: true });

    await API.get({ path: '/project/translations', query: { key: 'abc', last_refresh: '17' } });

    expect(requests).toHaveLength(1);
    expect(requests[0].pathname).toBe('/project/translations');
    expect(requests[0].query).toEqual({ key: 'abc', last_refresh: '17' });
  });

  it('always sends JSON content negotiation headers', async () => {
    mockRoute('GET', '/project', { ok: true });

    await API.get({ path: '/project' });

    expect(requests[0].headers['content-type']).toBe('application/json');
    expect(requests[0].headers['accept']).toBe('application/json');
  });

  it('announces the v3 dialect on every request', async () => {
    // Without this header the API treats the dashboard as a v2 client and answers with 19
    // languages, Chinese as `cn` and Czech as `cz`. The dashboard ships with the API, so
    // it must always speak v3. This is not the version of the i18n-keyless-react SDK the
    // dashboard uses for its own UI strings — that sends its own header.
    mockRoute('GET', '/project', { ok: true });

    await API.get({ path: '/project' });

    expect(requests[0].headers['version']).toBe('3.0.0');
  });

  it('lets a caller override the dialect header if it ever needs to', async () => {
    mockRoute('GET', '/project', { ok: true });

    await API.get({ path: '/project', headers: { Version: '2.6.0' } });

    expect(requests[0].headers['version']).toBe('2.6.0');
  });

  it('lets the caller add headers without losing the defaults', async () => {
    mockRoute('GET', '/project', { ok: true });

    await API.get({ path: '/project', headers: { Authorization: 'Bearer token-123' } });

    expect(requests[0].headers['authorization']).toBe('Bearer token-123');
    expect(requests[0].headers['accept']).toBe('application/json');
  });

  it('sends cookies by default, because dashboard auth rides on one', async () => {
    // The JWT lives in the `i18nkeyless_express_jwt` cookie. Dropping `credentials`
    // logs every dashboard user out with no visible error.
    const fetchSpy = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    mockRoute('GET', '/user/me', { ok: true });

    await API.get({ path: '/user/me' });

    expect(fetchSpy.mock.calls[0][1]).toMatchObject({ credentials: 'include' });
  });

  it.each([
    ['post', 'POST'],
    ['put', 'PUT'],
    ['delete', 'DELETE'],
  ] as const)('sends %s as %s', async (method, expected) => {
    mockRoute(expected, '/project', { ok: true });

    await API[method]({ path: '/project' });

    expect(requests[0].method).toBe(expected);
  });

  it('serialises the body as JSON', async () => {
    mockRoute('POST', '/user/connexion', { ok: true });

    await API.post({
      path: '/user/connexion',
      body: { email: 'a@b.com', passwordUser: 'secret', newUserToken: null },
    });

    expect(requests[0].body).toEqual({ email: 'a@b.com', passwordUser: 'secret', newUserToken: null });
  });

  it('sends no body when none was given', async () => {
    const fetchSpy = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    mockRoute('GET', '/project', { ok: true });

    await API.get({ path: '/project' });

    expect(fetchSpy.mock.calls[0][1]).toMatchObject({ body: null });
  });
});

describe('services/api responses', () => {
  let API: Awaited<ReturnType<typeof loadApi>>;

  beforeEach(async () => {
    API = await loadApi();
  });

  it('returns the parsed JSON payload', async () => {
    mockRoute('GET', '/project', { ok: true, data: { projects: [{ key: 'k1' }] } });

    const response = await API.get({ path: '/project' });

    expect(response).toEqual({ ok: true, data: { projects: [{ key: 'k1' }] } });
  });

  it('returns the error payload as-is on a 4xx, rather than throwing', async () => {
    // Every caller branches on `response.ok`, so a rejected promise would be an unhandled
    // rejection instead of the error message the screens are written to display.
    mockRoute('POST', '/user/connexion', { ok: false, error: 'Wrong password' }, 401);

    const response = await API.post({ path: '/user/connexion', body: {} });

    expect(response).toEqual({ ok: false, error: 'Wrong password' });
  });

  it('hands back the raw Response when the body is not JSON at all', async () => {
    // A proxy 502 or an HTML error page. `response.json()` throws, the catch swallows it,
    // and execution falls through to `return response`. Callers then read `response.ok`,
    // which on a real Response means the HTTP status — not the API's `ok` field. Pinned so
    // the difference is visible rather than surprising.
    mockMalformedJson('GET', '/project');
    vi.spyOn(console, 'log').mockImplementation(() => {});

    const response = await API.get({ path: '/project' });

    expect(response).toBeInstanceOf(Response);
    expect(response.ok).toBe(false);
    expect(response.status).toBe(502);
  });

  it('returns a user-facing fallback when the network itself fails', async () => {
    mockNetworkFailure('GET', '/project');
    vi.spyOn(console, 'log').mockImplementation(() => {});

    const response = await API.get({ path: '/project' });

    expect(response.ok).toBe(false);
    expect(response.error).toBe('Something went wrong. Please try again in a moment.');
  });
});
