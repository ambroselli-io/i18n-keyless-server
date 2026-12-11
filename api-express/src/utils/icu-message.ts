/**
 * The server half of plurals, ordinals and select (`count` / `select` on the SDKs).
 *
 * A cell of such a row holds an ICU MessageFormat message instead of plain text:
 *
 *   {count, plural, one {{count} товар} few {{count} товара} many {{count} товаров} other {{count} товара}}
 *   {count, selectordinal, one {{count}er} other {{count}e}}
 *   {gender, select, male {Il est connecté} female {Elle est connectée} other {Connecté}}
 *
 * The model writes it; this file says what it must contain (`MessageFormatSpec`), checks
 * what came back against the CLDR categories of the target language (`Intl.PluralRules`,
 * the same tables the SDK picks a branch with), and reads a spec back out of a stored cell
 * so a later request — from an SDK that does not send the format, or from the MCP tool —
 * keeps the row in the same shape.
 *
 * The parser is the SDK's (`i18n-keyless-core/message-format.ts`, protocol section 5.4),
 * kept in step by `src/__tests__/icu-message.test.ts`. No apostrophe escaping, no
 * `offset:`, no other argument type: the model is asked for none of that.
 */

export type PluralType = 'cardinal' | 'ordinal';

/** What a row's cells must hold. `select` maps a variable to every value it must name. */
export type MessageFormatSpec = {
  plural?: PluralType;
  select?: Record<string, string[]>;
};

export type IcuKind = 'plural' | 'selectordinal' | 'select';

export type IcuBlock = {
  variable: string;
  kind: IcuKind;
  branches: Record<string, string>;
  start: number;
  end: number;
};

/** The variable a plural / ordinal switches on. Fixed by the protocol. */
export const PLURAL_VARIABLE = 'count';

/** ICU select keys and variables are identifiers; values are what the SDK sends as-is. */
export const ICU_VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const ICU_SELECT_VALUE = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;
/** Bounds on a select, so a row never explodes into hundreds of branches. */
export const MAX_SELECT_VARIABLES = 2;
export const MAX_SELECT_VALUES = 10;

const BRANCH_KEY = /^(=\d+|[A-Za-z_][A-Za-z0-9_-]*)$/;

function skipWhitespace(text: string, at: number): number {
  while (at < text.length && /\s/.test(text[at])) at++;
  return at;
}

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

function parseBlockAt(text: string, open: number): IcuBlock | null {
  const end = closingBrace(text, open);
  if (end === -1) return null;
  const inner = text.slice(open + 1, end - 1);
  const firstComma = inner.indexOf(',');
  if (firstComma === -1) return null;
  const variable = inner.slice(0, firstComma).trim();
  if (!ICU_VARIABLE.test(variable)) return null;
  const secondComma = inner.indexOf(',', firstComma + 1);
  if (secondComma === -1) return null;
  const kind = inner.slice(firstComma + 1, secondComma).trim();
  if (kind !== 'plural' && kind !== 'selectordinal' && kind !== 'select') return null;
  const branches: Record<string, string> = {};
  let at = secondComma + 1;
  for (;;) {
    at = skipWhitespace(inner, at);
    if (at >= inner.length) break;
    const bodyOpen = inner.indexOf('{', at);
    if (bodyOpen === -1) return null;
    const key = inner.slice(at, bodyOpen).trim();
    if (!BRANCH_KEY.test(key)) return null;
    const bodyEnd = closingBrace(inner, bodyOpen);
    if (bodyEnd === -1) return null;
    branches[key] = inner.slice(bodyOpen + 1, bodyEnd - 1);
    at = bodyEnd;
  }
  if (Object.keys(branches).length === 0) return null;
  return { variable, kind, branches, start: open, end };
}

/** The first well-formed block at or after `from`; a plain `{name}` placeholder is skipped. */
export function findIcuBlock(text: string, from = 0): IcuBlock | null {
  let open = text.indexOf('{', from);
  while (open !== -1) {
    const block = parseBlockAt(text, open);
    if (block) return block;
    open = text.indexOf('{', open + 1);
  }
  return null;
}

/** Every block of a message, outer ones first, then the ones nested in their branches. */
export function icuBlocksOf(text: string): IcuBlock[] {
  const blocks: IcuBlock[] = [];
  const walk = (part: string) => {
    for (let block = findIcuBlock(part); block; block = findIcuBlock(part, block.end)) {
      blocks.push(block);
      for (const body of Object.values(block.branches)) walk(body);
    }
  };
  walk(text);
  return blocks;
}

export function isIcuMessage(text: string | null | undefined): boolean {
  return !!text && text.includes('{') && findIcuBlock(text) !== null;
}

/** The CLDR categories of a language, sorted. Node ships full ICU, so this never falls back in practice. */
export function pluralCategoriesFor(lang: string, type: PluralType): string[] {
  try {
    const categories = new Intl.PluralRules(lang, { type }).resolvedOptions().pluralCategories;
    if (categories.length > 0) return [...categories].sort();
  } catch {
    // fall through
  }
  return type === 'cardinal' ? ['one', 'other'] : ['other'];
}

/** The numbers `pluralSamplesFor` tries, in order: integers first, then decimals for the categories only they reach (Russian `other`). */
const SAMPLE_CANDIDATES: number[] = [
  ...Array.from({ length: 1001 }, (_, n) => n),
  1000000,
  2000000,
  10000000,
  0.5,
  1.5,
  2.5,
];
const MAX_SAMPLES = 5;

/**
 * A few numbers per CLDR category of a language, from `Intl.PluralRules`. The model is
 * given these with the category names: a name alone misleads it. French, Spanish,
 * Italian, Portuguese and Catalan have `one`, `many` and `other`, and `many` is not "the
 * plural": it only covers round millions ("1 000 000 de jours"), `other` is the ordinary
 * plural (2, 3, 7). Asked for the names alone, the model put the singular in `other`
 * ("7 jour").
 */
export function pluralSamplesFor(lang: string, type: PluralType): Record<string, number[]> {
  const samples: Record<string, number[]> = {};
  for (const category of pluralCategoriesFor(lang, type)) samples[category] = [];
  let rules: Intl.PluralRules | null = null;
  try {
    rules = new Intl.PluralRules(lang, { type });
  } catch {
    // no samples: the names alone, as before
  }
  if (!rules) return samples;
  for (const n of SAMPLE_CANDIDATES) {
    const integer = Number.isInteger(n);
    if (type === 'ordinal' && !integer) continue;
    const list = samples[rules.select(n)];
    // a decimal only names a category no integer reaches
    if (!integer && list && list.some(Number.isInteger)) continue;
    if (list && list.length < MAX_SAMPLES) list.push(n);
  }
  return samples;
}

/** `one (0, 1), many (1000000, 2000000), other (2, 3, 4, 5, 6)`: the categories of a language, with their numbers. */
export function describePluralCategories(lang: string, type: PluralType): string {
  return Object.entries(pluralSamplesFor(lang, type))
    .map(([category, numbers]) => (numbers.length ? `${category} (${numbers.join(', ')})` : category))
    .join(', ');
}

/** A branch body reduced to its words: no `{count}`, one space, lower case. */
function wordsOf(body: string): string {
  return body
    .replace(new RegExp(`\\{${PLURAL_VARIABLE}\\}`, 'g'), ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * True when two texts have the same words but one, and that word is the same word with
 * another ending ("jour" / "jours", "giorno" / "giorni"): the singular and the plural of
 * one noun. Where `many` only covers millions it is `other` plus a preposition ("jours" /
 * "de jours") or `other` itself, never another inflection of it.
 */
function inflectedApart(a: string, b: string): boolean {
  const left = a.split(' ');
  const right = b.split(' ');
  if (a === b || left.length !== right.length) return false;
  const differing = left.map((word, i) => [word, right[i]]).filter(([x, y]) => x !== y);
  return differing.every(([x, y]) => {
    let common = 0;
    while (common < x.length && common < y.length && x[common] === y[common]) common++;
    return common >= 3 && common >= Math.min(x.length, y.length) - 1;
  });
}

/**
 * The mistake the category names invite (see `pluralSamplesFor`): in a language whose
 * `many` only covers millions, `other` written as the singular and `many` as the plural,
 * which renders "7 jour". Detected when `many` and `other` hold the same noun with two
 * endings (`inflectedApart`). The right answer ("{count} jours" / "{count} de
 * jours") and an identical `many` / `other` both pass. Null when the block is fine.
 */
function pluralShapeProblem(block: IcuBlock, lang: string, type: PluralType): string | null {
  if (type !== 'cardinal') return null;
  const other = block.branches.other;
  if (other === undefined) return null;
  const samples = pluralSamplesFor(lang, type);
  for (const [category, numbers] of Object.entries(samples)) {
    if (category === 'other' || numbers.length === 0 || numbers.some((n) => n < 1000000)) continue;
    const body = block.branches[category];
    if (body === undefined) continue;
    if (!inflectedApart(wordsOf(body), wordsOf(other))) continue;
    return `in ${lang}, "other" covers the ordinary plural (${samples.other
      .filter((n) => n >= 2)
      .slice(0, 3)
      .join(
        ', ',
      )}, ...) and must be written as a plural, not as the singular; "${category}" only covers round millions (${
      numbers[0]
    })`;
  }
  return null;
}

/** True when a spec asks for anything at all. */
export function hasSpec(spec: MessageFormatSpec | undefined): spec is MessageFormatSpec {
  return !!spec && (!!spec.plural || Object.keys(spec.select ?? {}).length > 0);
}

/** The spec a request describes: `plural` as sent, `select` as one value per variable. */
export function specFromRequest(
  plural: PluralType | undefined,
  select: Record<string, string> | undefined,
): MessageFormatSpec | undefined {
  const spec: MessageFormatSpec = {};
  if (plural) spec.plural = plural;
  if (select) {
    const entries = Object.entries(select).filter(([, value]) => value !== '');
    if (entries.length > 0) spec.select = Object.fromEntries(entries.map(([name, value]) => [name, [value]]));
  }
  return hasSpec(spec) ? spec : undefined;
}

/**
 * The spec a stored message already satisfies: the plural kind on `count`, and every
 * select value it names (minus `other`). Undefined for plain text.
 */
export function specFromMessage(text: string | null | undefined): MessageFormatSpec | undefined {
  if (!text) return undefined;
  const spec: MessageFormatSpec = {};
  for (const block of icuBlocksOf(text)) {
    if (block.kind === 'select') {
      const values = Object.keys(block.branches).filter((key) => key !== 'other');
      const known = spec.select?.[block.variable] ?? [];
      spec.select = { ...spec.select, [block.variable]: [...new Set([...known, ...values])] };
    } else if (block.variable === PLURAL_VARIABLE) {
      spec.plural = block.kind === 'selectordinal' ? 'ordinal' : 'cardinal';
    }
  }
  return hasSpec(spec) ? spec : undefined;
}

/** The union of two specs: the request wins on the plural kind, select values accumulate. */
export function mergeSpecs(
  existing: MessageFormatSpec | undefined,
  requested: MessageFormatSpec | undefined,
): MessageFormatSpec | undefined {
  if (!hasSpec(existing)) return hasSpec(requested) ? requested : undefined;
  if (!hasSpec(requested)) return existing;
  const spec: MessageFormatSpec = {};
  const plural = requested.plural ?? existing.plural;
  if (plural) spec.plural = plural;
  const variables = new Set([...Object.keys(existing.select ?? {}), ...Object.keys(requested.select ?? {})]);
  if (variables.size > 0) {
    spec.select = {};
    for (const variable of variables) {
      spec.select[variable] = [
        ...new Set([...(existing.select?.[variable] ?? []), ...(requested.select?.[variable] ?? [])]),
      ];
    }
  }
  return spec;
}

/** A 400-able problem with a spec a client sent, or null. */
export function specError(spec: MessageFormatSpec | undefined): string | null {
  if (!hasSpec(spec)) return null;
  const select = spec.select ?? {};
  const variables = Object.keys(select);
  if (variables.length > MAX_SELECT_VARIABLES) {
    return `select: at most ${MAX_SELECT_VARIABLES} variables`;
  }
  for (const variable of variables) {
    if (!ICU_VARIABLE.test(variable)) return `select: "${variable}" is not a valid variable name`;
    if (variable === PLURAL_VARIABLE) return `select: "${PLURAL_VARIABLE}" is reserved for the plural`;
    if (variable === 'other') return 'select: "other" is not a variable name';
    for (const value of select[variable]) {
      if (!ICU_SELECT_VALUE.test(value)) return `select: "${value}" is not a valid value for "${variable}"`;
      if (value === 'other') return `select: "other" is reserved, it is the fallback branch of "${variable}"`;
    }
    if (select[variable].length > MAX_SELECT_VALUES) {
      return `select: at most ${MAX_SELECT_VALUES} values for "${variable}"`;
    }
  }
  return null;
}

/**
 * Whether a stored message carries everything the spec asks for: the plural kind on
 * `count`, and for each select variable a block naming every value plus `other`. Lenient
 * on the plural categories (an admin may hand-type an override): that strictness is for
 * what the model answers, `validateIcuMessage`.
 */
export function messageSatisfies(text: string | null | undefined, spec: MessageFormatSpec): boolean {
  if (!text) return false;
  const blocks = icuBlocksOf(text);
  if (spec.plural) {
    const kind = spec.plural === 'ordinal' ? 'selectordinal' : 'plural';
    if (!blocks.some((block) => block.variable === PLURAL_VARIABLE && block.kind === kind)) return false;
  }
  for (const [variable, values] of Object.entries(spec.select ?? {})) {
    const selects = blocks.filter((block) => block.variable === variable && block.kind === 'select');
    if (selects.length === 0) return false;
    for (const block of selects) {
      if (!('other' in block.branches)) return false;
      if (values.some((value) => !(value in block.branches))) return false;
    }
  }
  return true;
}

/**
 * What the model must answer for one language. Null when the message is right; else the
 * reason, worded for the model, so a retry can quote it.
 *
 * - exactly the CLDR categories of `lang` on the `count` block(s) (`=N` extras allowed),
 * - for each select variable, branches = the values plus `other`, nothing else,
 * - no block on a variable the spec does not name, no `#` (the SDK fills `{count}`),
 * - no singular in `other` where `many` only covers millions (`pluralShapeProblem`),
 * - a message that is nothing but text when the spec asks for a block is wrong too.
 */
export function validateIcuMessage(text: string, lang: string, spec: MessageFormatSpec): string | null {
  if (!text.trim()) return 'the message is empty';
  const blocks = icuBlocksOf(text);
  const known = new Set<string>([
    ...(spec.plural ? [PLURAL_VARIABLE] : []),
    ...Object.keys(spec.select ?? {}),
  ]);
  for (const block of blocks) {
    if (!known.has(block.variable)) return `unexpected block on "${block.variable}"`;
  }
  if (spec.plural) {
    const kind = spec.plural === 'ordinal' ? 'selectordinal' : 'plural';
    const plurals = blocks.filter((block) => block.variable === PLURAL_VARIABLE);
    if (plurals.length === 0) return `missing the {${PLURAL_VARIABLE}, ${kind}, ...} block`;
    const expected = pluralCategoriesFor(lang, spec.plural);
    for (const block of plurals) {
      if (block.kind !== kind) return `the "${PLURAL_VARIABLE}" block must be "${kind}", not "${block.kind}"`;
      const categories = Object.keys(block.branches)
        .filter((key) => !key.startsWith('='))
        .sort();
      if (categories.join(',') !== expected.join(',')) {
        return `the ${kind} categories for ${lang} must be exactly: ${expected.join(', ')} (got: ${
          categories.join(', ') || 'none'
        })`;
      }
      for (const body of Object.values(block.branches)) {
        if (body.includes('#')) return `use {${PLURAL_VARIABLE}} for the number, never #`;
      }
      const shape = pluralShapeProblem(block, lang, spec.plural);
      if (shape) return shape;
    }
  }
  for (const [variable, values] of Object.entries(spec.select ?? {})) {
    const selects = blocks.filter((block) => block.variable === variable);
    if (selects.length === 0) return `missing the {${variable}, select, ...} block`;
    const expected = [...new Set([...values, 'other'])].sort();
    for (const block of selects) {
      if (block.kind !== 'select') return `the "${variable}" block must be "select"`;
      const keys = Object.keys(block.branches).sort();
      if (keys.join(',') !== expected.join(',')) {
        return `the select branches for "${variable}" must be exactly: ${expected.join(
          ', ',
        )} (got: ${keys.join(', ')})`;
      }
    }
  }
  return null;
}

/**
 * `#` is standard ICU for "the number", and models write it about half the time however
 * the prompt words it, the corrective call included. The SDK fills `{count}`, not `#`, so
 * every `#` inside a `count` block (a select nested in it included) becomes `{count}`.
 * Blocks nested in a select are walked too. A block is rebuilt only when it changed.
 */
function hashToCount(text: string, kind: IcuKind, inPlural = false): string {
  let out = text;
  const outer: IcuBlock[] = [];
  for (let block = findIcuBlock(text); block; block = findIcuBlock(text, block.end)) outer.push(block);
  for (const block of outer.reverse()) {
    const plural = inPlural || (block.variable === PLURAL_VARIABLE && block.kind === kind);
    const branches = Object.entries(block.branches).map(([key, body]) => {
      const walked = hashToCount(body, kind, plural);
      return [key, plural ? walked.replace(/#/g, `{${PLURAL_VARIABLE}}`) : walked];
    });
    if (branches.every(([key, body]) => block.branches[key] === body)) continue;
    out = `${out.slice(0, block.start)}{${block.variable}, ${block.kind}, ${branches
      .map(([key, body]) => `${key} {${body}}`)
      .join(' ')}}${out.slice(block.end)}`;
  }
  return out;
}

/**
 * The last resort after a failed retry: a `#` becomes `{count}` (`hashToCount`), and a
 * message whose only fault is a *missing* plural category gets that category from `other`
 * (the generic form, readable if not perfect), so the cell is filled instead of retried on
 * every request. Null when nothing else fits.
 */
export function repairIcuMessage(text: string, lang: string, spec: MessageFormatSpec): string | null {
  if (!spec.plural) return null;
  const kind = spec.plural === 'ordinal' ? 'selectordinal' : 'plural';
  const expected = pluralCategoriesFor(lang, spec.plural);
  text = hashToCount(text, kind);
  let repaired = text;
  // Outer blocks only, rebuilt right to left so the offsets stay valid.
  const outer: IcuBlock[] = [];
  for (let block = findIcuBlock(text); block; block = findIcuBlock(text, block.end)) outer.push(block);
  for (const block of outer.reverse()) {
    if (block.variable !== PLURAL_VARIABLE || block.kind !== kind) continue;
    const other = block.branches.other;
    if (other === undefined) return null;
    const present = Object.keys(block.branches);
    if (present.some((key) => !key.startsWith('=') && !expected.includes(key))) return null;
    const missing = expected.filter((category) => !(category in block.branches));
    if (missing.length === 0) continue;
    const branches = [...present, ...missing].map(
      (key) => `${key} {${key in block.branches ? block.branches[key] : other}}`,
    );
    repaired = `${repaired.slice(0, block.start)}{${PLURAL_VARIABLE}, ${kind}, ${branches.join(
      ' ',
    )}}${repaired.slice(block.end)}`;
  }
  return validateIcuMessage(repaired, lang, spec) === null ? repaired : null;
}
