/**
 * Every endpoint the dashboard calls is a route the API serves.
 *
 * The page tests mock `fetch` and assert the URL the dashboard *sends*; nothing there knows
 * whether the API *answers* it. A renamed route is invisible to the type system too — the
 * dashboard shares the API's types, not its router. So this test reads the router from the
 * API source (the same helper the API suite uses) and looks every `api.<method>({ path })`
 * call in `src/` up in it.
 *
 * Runs in CI on a change to either package (deploy.yml runs the dashboard suite when
 * `api-express/**` changes).
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { apiRoutes, matchesRoute, type Method } from '@api/src/__tests__/helpers/routes';

const SRC = path.resolve(import.meta.dirname, '..');

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      walk(full, acc);
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

interface Call {
  method: Method;
  /** With template expressions replaced by a placeholder segment. */
  path: string;
  source: string;
}

/**
 * `API.get({ ..., path: '/project/translations' })` and the template form
 * `` path: `/project/translations/${rowId}` ``. The first `path:` after the method name is
 * taken, so an `API.*` call with no literal path nearby is reported.
 */
function dashboardCalls(): Call[] {
  const calls: Call[] = [];
  // The call's argument may nest objects (body, headers) to any depth, so the path is looked
  // for in the text that follows the call, not inside a balanced-brace match.
  const re = /\b(?:api|API)\.(get|post|put|delete)\(\{/g;
  for (const file of walk(SRC)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(re)) {
      const line = text.slice(0, m.index).split('\n').length;
      const source = `${path.relative(SRC, file)}:${line}`;
      const p = /\bpath:\s*(?:'([^']*)'|`([^`]*)`)/.exec(text.slice(m.index, m.index + 600));
      expect(p, `${source}: API.${m[1]}() without a literal path — the route cannot be checked`).not.toBeNull();
      const raw = p![1] ?? p![2];
      calls.push({ method: m[1] as Method, path: raw.replace(/\$\{[^}]*\}/g, 'x'), source });
    }
  }
  // fetch('/instance') in main.tsx runs before the ApiService exists.
  const main = fs.readFileSync(path.join(SRC, 'main.tsx'), 'utf8');
  for (const m of main.matchAll(/\bfetch\(\s*'(\/[^']*)'/g)) {
    calls.push({ method: 'get', path: m[1], source: `main.tsx:${main.slice(0, m.index).split('\n').length}` });
  }
  return calls;
}

describe('the dashboard calls routes the API serves', () => {
  const routes = apiRoutes();
  const calls = dashboardCalls();

  it('found the calls', () => {
    expect(calls.length).toBeGreaterThan(20);
  });

  it('every call has a route', () => {
    const orphans = calls
      .filter((c) => !matchesRoute(routes, c.method, c.path))
      .map((c) => `${c.method.toUpperCase()} ${c.path}  (${c.source})`);
    expect(orphans, 'dashboard calls with no route in api-express').toEqual([]);
  });
});
