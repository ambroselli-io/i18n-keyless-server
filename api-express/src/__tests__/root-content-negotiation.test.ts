/**
 * `GET /` answers two audiences from one URL: an agent that reads markdown, and a human who
 * came for the dashboard. This is the test that was missing on 2026-09-08, when the root of
 * `app.i18n-keyless.com` sent every human to `docs.i18n-keyless.com/llms.txt` with a `301`.
 *
 * The cause was a naive `req.accepts('text/markdown')`, which is true in every browser (the
 * wildcard that ends an Accept header matches whatever you ask about). The bug survived
 * because the suite tested a COPY of the handler, retyped inside the test file. So these
 * tests import the real middleware and the real dashboard mount, and compose them exactly
 * as `index.ts` does. There is no second copy of the rule left to drift from.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import express from 'express';
import { rootMarkdown, prefersMarkdown } from '~/middlewares/markdown-root';
import { mountDashboard } from '~/service/dashboard';
import { notFound, sendError } from '~/middlewares/errors';

const DASHBOARD_HTML = '<!doctype html><title>i18n-keyless dashboard</title><div id="root"></div>';
const DOCS_MARKDOWN = '# i18n-keyless\n\nThe llms.txt of the docs site.\n';

// The dashboard build this test serves. `vi.hoisted` because the `~/config` mock below is
// hoisted above every import and its factory closes over the path.
const dist = vi.hoisted(() => `${process.env.DATA_DIR}/root-negotiation-dashboard-dist`);

vi.mock('~/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/config')>()),
  DASHBOARD_DIST: dist,
}));

/** How many times the root handler went to fetch the docs. */
let docsLoads = 0;
const loadDocs = async () => {
  docsLoads += 1;
  return { text: DOCS_MARKDOWN };
};

// The header Chrome, Safari and Firefox all send on a navigation.
const BROWSER_ACCEPT =
  'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8';

let app: express.Express;

beforeAll(async () => {
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), DASHBOARD_HTML);

  // The root chain of `index.ts`: content negotiation first, the dashboard SPA last.
  app = express();
  app.get('/', rootMarkdown(loadDocs));
  await mountDashboard(app);
  app.use(notFound);
  app.use(sendError);
});

afterAll(() => rmSync(dist, { recursive: true, force: true }));

/**
 * `.redirects(0)` on every request is not a detail. Supertest FOLLOWS a redirect by
 * default, so the production `301` came back as a `200` fetched from the real docs site —
 * an assertion on the status passed while the bug was live.
 */
const get = (accept?: string) => {
  const req = request(app).get('/').redirects(0);
  return accept ? req.set('Accept', accept) : req;
};

describe('GET / — the dashboard for a human', () => {
  // THE regression. A redirect here is the exact production bug, and a browser caches it.
  it('serves the dashboard, not a redirect, for a browser Accept header', async () => {
    const res = await get(BROWSER_ACCEPT);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toContain('i18n-keyless dashboard');
    expect(res.headers.location).toBeUndefined();
  });

  it.each([BROWSER_ACCEPT, '*/*', 'text/html', 'text/html,*/*;q=0.8'])(
    'never redirects the root away from this origin — Accept: %s',
    async (accept) => {
      const res = await get(accept);
      expect(res.status).toBe(200);
      expect(res.headers.location).toBeUndefined();
    },
  );

  it('serves the dashboard for a wildcard Accept header (curl, fetch)', async () => {
    const res = await get('*/*');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
  });

  it('serves the dashboard when the client sends no Accept header', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
  });

  it('serves the dashboard when HTML outranks markdown', async () => {
    const res = await get('text/html;q=0.9, text/markdown;q=0.8');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
  });

  it('does not fetch the docs site to serve a browser', async () => {
    const before = docsLoads;
    await get(BROWSER_ACCEPT);
    expect(docsLoads).toBe(before);
  });
});

describe('GET / — the docs for an agent', () => {
  it('returns the llms.txt markdown when the client asks only for markdown', async () => {
    const res = await get('text/markdown');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/markdown');
    expect(res.text).toBe(DOCS_MARKDOWN);
    expect(res.headers.location).toBeUndefined();
  });

  it('returns the markdown when markdown outranks HTML', async () => {
    const res = await get('text/markdown;q=0.9, text/html;q=0.8');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/markdown');
  });

  it('varies on Accept, so a cache keeps the two answers apart', async () => {
    const res = await get('text/markdown');
    expect(res.headers.vary).toContain('Accept');
    expect(res.headers['cache-control']).toContain('max-age=3600');
  });
});

describe('prefersMarkdown', () => {
  // A real Express request, built by Express itself: the predicate is only ever as right as
  // the header parsing underneath it.
  const probe = express();
  probe.get('/', (req, res) => {
    res.json({ markdown: prefersMarkdown(req) });
  });

  it.each([
    ['text/markdown', true],
    ['text/markdown;q=1.0', true],
    ['text/markdown, text/html;q=0.5', true],
    ['text/plain, text/markdown', true],
    ['text/markdown;q=0.9, text/html;q=0.8', true],
    [BROWSER_ACCEPT, false],
    ['*/*', false],
    ['text/html', false],
    ['text/html, */*', false],
    ['text/html;q=0.9, text/markdown;q=0.8', false],
    ['application/json', false],
    [undefined, false],
  ])('Accept: %s → %s', async (accept, expected) => {
    const req = request(probe).get('/');
    const res = await (accept ? req.set('Accept', accept) : req);
    expect(res.body.markdown).toBe(expected);
  });
});
