/**
 * The dashboard's view of a plural / select cell.
 *
 * A key rendered with `count` or `select` stores one ICU MessageFormat message per language
 * (`api-express/src/utils/icu-message.ts` writes and validates it):
 *
 *   {count, plural, one {{count} article} other {{count} articles}}
 *   {gender, select, male {Il est connecté} female {Elle est connectée} other {Connecté}}
 *
 * Nobody should edit that string by hand. This file splits a message with ONE outer block
 * into its branches, so the cell shows and edits one line per form, and joins the edited
 * branches back into the same message. A message the editor does not understand (two outer
 * blocks, a nested block, a stray `{`) is left as raw text, edited as before.
 */

export type IcuKind = 'plural' | 'selectordinal' | 'select';

export type IcuBranches = {
  variable: string;
  kind: IcuKind;
  /** Text before and after the block, usually empty. */
  prefix: string;
  suffix: string;
  /** In the message's order: `one`, `few`, `other`, `=0`, a select value... */
  branches: Array<{ key: string; body: string }>;
};

const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const BRANCH_KEY = /^(=\d+|[A-Za-z_][A-Za-z0-9_-]*)$/;

function closingBrace(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

function parseBlockAt(text: string, open: number): { block: IcuBranches; end: number } | null {
  const end = closingBrace(text, open);
  if (end === -1) return null;
  const inner = text.slice(open + 1, end - 1);
  const firstComma = inner.indexOf(',');
  if (firstComma === -1) return null;
  const variable = inner.slice(0, firstComma).trim();
  if (!VARIABLE.test(variable)) return null;
  const secondComma = inner.indexOf(',', firstComma + 1);
  if (secondComma === -1) return null;
  const kind = inner.slice(firstComma + 1, secondComma).trim();
  if (kind !== 'plural' && kind !== 'selectordinal' && kind !== 'select') return null;
  const branches: Array<{ key: string; body: string }> = [];
  let at = secondComma + 1;
  for (;;) {
    while (at < inner.length && /\s/.test(inner[at])) at++;
    if (at >= inner.length) break;
    const bodyOpen = inner.indexOf('{', at);
    if (bodyOpen === -1) return null;
    const key = inner.slice(at, bodyOpen).trim();
    if (!BRANCH_KEY.test(key)) return null;
    const bodyEnd = closingBrace(inner, bodyOpen);
    if (bodyEnd === -1) return null;
    branches.push({ key, body: inner.slice(bodyOpen + 1, bodyEnd - 1) });
    at = bodyEnd;
  }
  if (branches.length === 0) return null;
  return { block: { variable, kind, prefix: '', suffix: '', branches }, end };
}

/**
 * The branches of a message with exactly one outer block and no nested one, or null:
 * plain text, a `{name}` placeholder, two blocks, a nested plural in a select.
 */
export function parseIcuBranches(text: string): IcuBranches | null {
  if (!text.includes('{')) return null;
  let open = text.indexOf('{');
  while (open !== -1) {
    const parsed = parseBlockAt(text, open);
    if (parsed) {
      const { block, end } = parsed;
      // one outer block only, and nothing block-like inside a branch
      if (parseIcuBranchesFrom(text, end)) return null;
      if (block.branches.some(({ body }) => parseIcuBranchesFrom(body, 0))) return null;
      return { ...block, prefix: text.slice(0, open), suffix: text.slice(end) };
    }
    open = text.indexOf('{', open + 1);
  }
  return null;
}

function parseIcuBranchesFrom(text: string, from: number): boolean {
  let open = text.indexOf('{', from);
  while (open !== -1) {
    if (parseBlockAt(text, open)) return true;
    open = text.indexOf('{', open + 1);
  }
  return false;
}

/** The message back from its branches: the inverse of `parseIcuBranches`. */
export function serializeIcuBranches(parsed: IcuBranches): string {
  const branches = parsed.branches.map(({ key, body }) => `${key} {${body}}`).join(' ');
  return `${parsed.prefix}{${parsed.variable}, ${parsed.kind}, ${branches}}${parsed.suffix}`;
}

/** What a branch key means to a human: `one` → "one (1)", `=0` → "exactly 0", a select value as is. */
export function describeBranch(kind: IcuKind, key: string): string {
  if (key.startsWith('=')) return `exactly ${key.slice(1)}`;
  if (kind === 'select') return key === 'other' ? 'other (any other value)' : key;
  const hints: Record<string, string> = {
    zero: 'zero',
    one: 'one (singular)',
    two: 'two',
    few: 'few',
    many: 'many',
    other: 'other (plural)',
  };
  return hints[key] ?? key;
}
