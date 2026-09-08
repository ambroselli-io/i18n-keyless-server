/**
 * The HTTP routes the API serves, read from the source rather than from a running app.
 *
 * `src/index.ts` calls `app.listen()` at import and exports nothing, so the real router
 * cannot be walked from a test. The registrations are declarative enough to read instead:
 * every controller is mounted with `app.use('/prefix', ..., xRouter)` and declares its
 * handlers with `router.<method>('/path', ...)`. This helper joins the two.
 *
 * It is shared with the dashboard suite (through its `@api` alias), so keep it free of any
 * import beyond node's own modules — nothing here may pull Prisma, Express or the config.
 *
 * NOTE: `controllers/translate.ts` contains two raw NUL bytes inside string literals. A
 * grep-based inventory silently treats that file as binary; `fs.readFileSync` does not.
 */
import fs from 'node:fs';
import path from 'node:path';

// `__dirname`, not `import.meta.url`: this tsconfig has no `module` setting (CommonJS for tsc),
// and vitest provides both in the ESM it runs.
const HERE = __dirname;
/** `api-express/src`. */
export const API_SRC = path.resolve(HERE, '../..');

export type Method = 'get' | 'post' | 'put' | 'delete';

export interface Route {
  method: Method;
  /** Express spelling: `/project/translations/:id`. */
  path: string;
  /** OpenAPI spelling: `/project/translations/{id}`. */
  openapiPath: string;
  /** Where the handler is declared, for failure messages. */
  source: string;
}

/**
 * The routes `@modelcontextprotocol/sdk`'s `mcpAuthRouter` generates. They are not written
 * anywhere in this repository, so they are listed here — `controllers/oauth.ts` documents
 * the same six in its header comment.
 */
export const OAUTH_SDK_ROUTES: Array<[Method, string]> = [
  ['get', '/authorize'],
  ['post', '/authorize'],
  ['post', '/token'],
  ['post', '/register'],
  ['post', '/revoke'],
  ['get', '/.well-known/oauth-authorization-server'],
  ['get', '/.well-known/oauth-protected-resource/mcp'],
];

function join(prefix: string, sub: string): string {
  const joined = `${prefix}${sub}`.replace(/\/+/g, '/');
  return joined.length > 1 ? joined.replace(/\/$/, '') : joined;
}

export function toOpenapiPath(expressPath: string): string {
  return expressPath.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

function route(method: Method, p: string, source: string): Route {
  return { method, path: p, openapiPath: toOpenapiPath(p), source };
}

/** `router.<method>(\n  '/path'` or `router.<method>('/path'` in one controller file. */
function controllerRoutes(file: string, prefix: string): Route[] {
  const text = fs.readFileSync(file, 'utf8');
  const out: Route[] = [];
  const re = /\brouter\.(get|post|put|delete)\(\s*'([^']*)'/g;
  for (const m of text.matchAll(re)) {
    const line = text.slice(0, m.index).split('\n').length;
    out.push(route(m[1] as Method, join(prefix, m[2]), `${path.relative(API_SRC, file)}:${line}`));
  }
  return out;
}

/**
 * Every route of the API, in the order `src/index.ts` mounts them.
 *
 * Reads: the `app.<method>('/path'` handlers declared inline in `index.ts`, the
 * `app.use('/prefix', ..., <name>Router)` mounts joined with their controller's own
 * `router.<method>(...)` declarations, and the OAuth routes the MCP SDK generates.
 */
export function apiRoutes(): Route[] {
  const indexFile = path.join(API_SRC, 'index.ts');
  const index = fs.readFileSync(indexFile, 'utf8');

  // import xRouter from './controllers/x.ts'
  const routerFiles = new Map<string, string>();
  for (const m of index.matchAll(
    /import\s+(\w+)(?:,\s*\{[^}]*\})?\s+from\s+'\.\/controllers\/([\w-]+)\.ts'/g,
  )) {
    routerFiles.set(m[1], path.join(API_SRC, 'controllers', `${m[2]}.ts`));
  }

  const routes: Route[] = [];
  for (const m of index.matchAll(/\bapp\.(get|post|put|delete)\(\s*'([^']*)'/g)) {
    const line = index.slice(0, m.index).split('\n').length;
    routes.push(route(m[1] as Method, m[2], `index.ts:${line}`));
  }
  // app.use('/path', (req, res) => ...) — an inline handler on every method; GET is what a
  // client sends there (today: /robots.txt).
  for (const m of index.matchAll(/\bapp\.use\(\s*'([^']*)'\s*,\s*(?:async\s*)?\(/g)) {
    const line = index.slice(0, m.index).split('\n').length;
    routes.push(route('get', m[1], `index.ts:${line}`));
  }
  // app.use('/prefix', <middlewares>, xRouter)
  for (const m of index.matchAll(/\bapp\.use\(\s*'([^']*)'[^;]*?\b(\w+Router)\s*\)/g)) {
    const file = routerFiles.get(m[2]);
    if (!file) throw new Error(`index.ts mounts ${m[2]} but does not import it from ./controllers`);
    routes.push(...controllerRoutes(file, m[1]));
  }
  for (const [method, p] of OAUTH_SDK_ROUTES)
    routes.push(route(method, p, 'controllers/oauth.ts (mcpAuthRouter)'));
  return routes;
}

/** True when `method` + a concrete path (`/project/translations/42`) hits one of `routes`. */
export function matchesRoute(routes: Route[], method: Method, concretePath: string): Route | undefined {
  const target = concretePath.replace(/\?.*$/, '').replace(/\/+$/, '') || '/';
  return routes.find((r) => {
    if (r.method !== method) return false;
    const pattern = new RegExp(`^${r.path.replace(/:[A-Za-z0-9_]+/g, '[^/]+')}$`);
    return pattern.test(target);
  });
}
