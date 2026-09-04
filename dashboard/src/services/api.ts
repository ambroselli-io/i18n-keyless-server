interface ApiArgs {
  path?: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body?: Record<string, any>;
  credentials?: RequestCredentials;
}

interface ApiExecuteArgs extends ApiArgs {
  method?: string;
}

/**
 * The language-code dialect this dashboard speaks, sent on every request. The API answers
 * each client in its own dialect, chosen by this header: without it the dashboard would be
 * treated as a v2 client and see only 19 languages.
 */
const WIRE_VERSION = '3.0.0';

/**
 * The API serves this dashboard from its own origin, so every request is relative. In
 * development Vite proxies the API paths to :1800 (see vite.config.ts), which keeps the
 * session cookie same-origin there too.
 */
class ApiService {
  host = '';
  getUrl = (path: string, query: Record<string, string> = {}) => {
    return `${this.host}${path}?${new URLSearchParams(query).toString()}`;
  };
  execute = async ({
    method = 'GET',
    path = '',
    query = {},
    headers = {},
    body,
    credentials = 'include',
  }: ApiExecuteArgs) => {
    try {
      const url = this.getUrl(path, query);

      const response = await fetch(url, {
        method,
        credentials,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Version: WIRE_VERSION,
          ...headers,
        },
        body: body ? JSON.stringify(body) : null,
      });

      if (response.json) {
        try {
          const readableRes = await response.json();
          return readableRes;
        } catch (e) {
          console.log('ERROR IN RESPONSE JSON', response);
          console.log(e);
        }
      }

      return response;
    } catch (e) {
      console.log(' error in api');
      console.log(e);
      return {
        ok: false,
        error: 'Something went wrong. Please try again in a moment.',
      };
    }
  };

  get = async (args: ApiArgs) => this.execute({ method: 'GET', ...args });
  post = async (args: ApiArgs) => this.execute({ method: 'POST', ...args });
  put = async (args: ApiArgs) => this.execute({ method: 'PUT', ...args });
  delete = async (args: ApiArgs) => this.execute({ method: 'DELETE', ...args });

  /**
   * For an endpoint whose successful body IS the file to save (e.g. a JSON export), rather
   * than the usual `{ ok, data, error, message }` envelope. `execute` always calls
   * `response.json()`, which would hand the caller a parsed object with no way to trigger a
   * download; this reads the body as a `Blob` instead and never assumes the success shape.
   *
   * A non-2xx response is still read as JSON, since every error path in the API answers in
   * the normal envelope.
   */
  getBlob = async ({ path = '', query = {}, headers = {} }: ApiArgs) => {
    try {
      const url = this.getUrl(path, query);
      const response = await fetch(url, {
        method: 'GET',
        credentials: 'include',
        headers: {
          Accept: 'application/json',
          Version: WIRE_VERSION,
          ...headers,
        },
      });

      if (!response.ok) {
        const body = await response.json().catch(() => null);
        return {
          ok: false as const,
          error: body?.error || 'Something went wrong. Please try again in a moment.',
        };
      }

      const disposition = response.headers.get('Content-Disposition') || '';
      const filenameMatch = disposition.match(/filename="([^"]+)"/);
      const blob = await response.blob();
      return { ok: true as const, blob, filename: filenameMatch?.[1] };
    } catch (e) {
      console.log(' error in api');
      console.log(e);
      return { ok: false as const, error: 'Something went wrong. Please try again in a moment.' };
    }
  };
}

const API = new ApiService();
export default API;
