import type { Translations } from '@prisma/client';
// type-only: this module must stay importable from the SPA, which shares these types
// but does not install the SDK's runtime.
import type { AVAILABLE_LANGS } from 'i18n-keyless-core';

/**
 * Language codes, the two dialects of them, and the `Translations` column each one lives in.
 *
 * v2 stored one table per primary language, one column per language, and spelled two codes
 * with a country tag: `cn` for Chinese and `cz` for Czech. v3 stores every language in one
 * table and spells those two `zh-Hans` and `cs`; the other 17 v2 codes are unchanged, and 29
 * more were added.
 *
 * Every client in the wild is still v2, so both spellings must be accepted on the way in and
 * the right one chosen on the way out. That is the whole job of this module:
 *
 *   ingress   toV3('cn')            -> 'zh-Hans'      (store one spelling, always v3)
 *   storage   langColumn('zh-Hans') -> 't_zh_hans'
 *   egress    toWire('zh-Hans','v2')-> 'cn'           (answer each client in its dialect)
 *
 * The authority for the list is the `Translations` table, NOT `i18n-keyless-core`: the
 * columns are what the database can actually hold, and they do not change when the npm
 * package is bumped. `_CoreLangsTravelOnTheWire` below fails the build if core ever ships a
 * code this module cannot place.
 */

/** The 48 languages v3 stores — one `t_<lang>` column each. */
export const V3_LANGS = [
  'ar',
  'bn',
  'ca',
  'zh-Hans',
  'zh-Hant',
  'hr',
  'cs',
  'da',
  'nl',
  'en',
  'en-GB',
  'fi',
  'fr',
  'fr-CA',
  'de',
  'el',
  'gu',
  'he',
  'hi',
  'hu',
  'id',
  'it',
  'ja',
  'kn',
  'ko',
  'ms',
  'ml',
  'mr',
  'no',
  'or',
  'pl',
  'pt',
  'pt-BR',
  'pa',
  'ro',
  'ru',
  'sk',
  'sl',
  'es',
  'es-MX',
  'sv',
  'ta',
  'te',
  'th',
  'tr',
  'uk',
  'ur',
  'vi',
] as const;

export type V3Lang = (typeof V3_LANGS)[number];

/**
 * The only two codes whose spelling moved. Everything else travels identically, which is
 * why a v2 client keeps working for 17 of its 19 languages without any translation at all.
 */
const V2_TO_V3 = {
  cn: 'zh-Hans',
  cz: 'cs',
} as const satisfies Record<string, V3Lang>;

const V3_TO_V2 = {
  'zh-Hans': 'cn',
  cs: 'cz',
} as const satisfies Partial<Record<V3Lang, string>>;

/** A code only v2 spells that way. */
export type V2OnlyLang = keyof typeof V2_TO_V3;

/** Anything a client may legitimately put on the wire, in either dialect. */
export type WireLang = V3Lang | V2OnlyLang;

/** Every accepted spelling, v3 plus the two v2-only ones. */
export const WIRE_LANGS: readonly WireLang[] = [...V3_LANGS, ...(Object.keys(V2_TO_V3) as V2OnlyLang[])];

const WIRE_LANG_SET = new Set<string>(WIRE_LANGS);
const V3_LANG_SET = new Set<string>(V3_LANGS);

/**
 * Which spelling of the language codes a given client understands. A v2 client silently
 * DROPS a code it does not recognise, so sending it `zh-Hans` loses Chinese with no error —
 * hence the whole dialect dance rather than a one-off rename.
 */
export type Dialect = 'v2' | 'v3';

/** True for any spelling this backend accepts, in either dialect. */
export function isWireLang(lang: string): lang is WireLang {
  return WIRE_LANG_SET.has(lang);
}

/** True for the canonical v3 spelling only — i.e. a value that has a column. */
export function isV3Lang(lang: string): lang is V3Lang {
  return V3_LANG_SET.has(lang);
}

/** Canonicalises a wire code to the single spelling that is stored. `cn` -> `zh-Hans`. */
export function toV3(lang: WireLang): V3Lang {
  return (V2_TO_V3 as Record<string, V3Lang>)[lang] ?? (lang as V3Lang);
}

/**
 * Canonicalises anything at all, returning undefined for a code with no column. Use on
 * values read back from free-form columns (`primary_language`, `supported_languages`),
 * which may still hold v2 spellings written before the migration.
 */
export function toV3OrUndefined(lang: string | null | undefined): V3Lang | undefined {
  if (!lang) return undefined;
  return isWireLang(lang) ? toV3(lang) : undefined;
}

/** Spells a stored code the way this client spells it. `zh-Hans` -> `cn` for a v2 client. */
export function toWire(lang: V3Lang, dialect: Dialect): WireLang {
  if (dialect === 'v3') return lang;
  return (V3_TO_V2 as Record<string, V2OnlyLang>)[lang] ?? lang;
}

/**
 * Splits a comma-separated language column into canonical v3 codes.
 *
 * Unknown entries are kept verbatim rather than dropped: `supported_languages` is free-form
 * and the GET endpoints have always emitted a bucket for whatever it contains, junk
 * included (a trailing comma, a duplicate, `__proto__`). Only empty entries are removed.
 */
export function splitLangList(list: string | null | undefined): string[] {
  return (list || '')
    .split(',')
    .filter(Boolean)
    .map((lang) => (isWireLang(lang) ? toV3(lang) : lang));
}

/**
 * `'zh-Hans'` -> `'t_zh_hans'`. Postgres folds unquoted identifiers to lower case and has no
 * `-` in a bare identifier, so the column is the code lowercased with dashes as underscores.
 */
type Underscored<S extends string> = S extends `${infer Head}-${infer Tail}`
  ? `${Head}_${Underscored<Tail>}`
  : S;

export type LangColumn = `t_${Lowercase<Underscored<V3Lang>>}`;

/** Fails the build if the schema and this module ever disagree about the columns. */
export type _ColumnsExistOnTheModel = LangColumn extends keyof Translations ? true : never;

/** Fails the build if `i18n-keyless-core` ships a code with nowhere to put it. */
export type _CoreLangsTravelOnTheWire = (typeof AVAILABLE_LANGS)[number] extends WireLang ? true : never;

export function langColumn(lang: V3Lang): LangColumn {
  return `t_${lang.toLowerCase().replace(/-/g, '_')}` as LangColumn;
}

/**
 * The column a code lives in, or undefined when it has none.
 *
 * Accepts either dialect, so it can be pointed straight at a client's request, at a
 * free-form `supported_languages` entry, or at what the model answered with.
 */
export function langColumnOrUndefined(lang: string): LangColumn | undefined {
  const v3Lang = toV3OrUndefined(lang);
  return v3Lang ? langColumn(v3Lang) : undefined;
}

/** Every language column, for the reads that genuinely need the whole row. */
export const ALL_LANG_COLUMNS: readonly LangColumn[] = V3_LANGS.map(langColumn);

/**
 * The 19 languages v2 shipped, spelled the way v2 spells them.
 *
 * A v2 client is answered with exactly these keys: it drops what it does not recognise, so
 * emitting the 29 languages added in v3 to it is noise at best. Kept as literals rather than
 * derived from `AVAILABLE_LANGS`, which becomes the v3 list at the core bump.
 */
export const V2_LANGS = [
  'fr',
  'en',
  'nl',
  'it',
  'de',
  'es',
  'pl',
  'pt',
  'ro',
  'hu',
  'sv',
  'tr',
  'ja',
  'cn',
  'cz',
  'ru',
  'ko',
  'ar',
  'el',
] as const satisfies readonly WireLang[];

/** The language codes to key a response with, in the dialect this client understands. */
export function wireLangs(dialect: Dialect): readonly WireLang[] {
  return dialect === 'v3' ? V3_LANGS : V2_LANGS;
}
