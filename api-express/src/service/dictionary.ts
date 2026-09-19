import { Prisma, TranslationsApiKeys } from '@prisma/client';
import prisma from '~/prisma';
import type { Translations } from 'i18n-keyless-core';
import {
  langColumnOrUndefined,
  splitLangList,
  toWire,
  type Dialect,
  type LangColumn,
  type V3Lang,
} from '~/utils/langs';

/**
 * The dictionary a client downloads: one namespace, rendered per language. Shared by the
 * `GET /translate/*` routes and by the bundle export (`service/bundle.ts`), so the file a
 * build ships is byte-for-byte what the same client would have fetched at runtime.
 */

/**
 * The columns a dictionary needs for a row that is NOT user-generated content: the key
 * (`source_text` + `context`), the language asked for, and enough to know whether the row
 * is UGC at all.
 */
export type DictRow = {
  id: number;
  source_lang: string;
  source_text: string;
  context: string;
  origin_language: string;
} & Partial<Record<LangColumn, string | null>>;

/**
 * A namespace's content version: row count + newest `updated_at`. One cheap aggregate
 * instead of re-reading every row. Any create/update bumps the max (`@updatedAt`), any
 * delete changes the count (or the max) — so comparing both detects every change.
 */
export type NamespaceVersion = { count: number; maxMs: number };

export async function namespaceVersion(apiKey: string, namespace: string): Promise<NamespaceVersion> {
  const { _max, _count } = await prisma.translations.aggregate({
    where: { api_key: apiKey, namespace },
    _max: { updated_at: true },
    _count: true,
  });
  return { count: _count, maxMs: _max.updated_at ? _max.updated_at.getTime() : 0 };
}

/** Every namespace the project has at least one row in, the default one first. */
export async function listNamespaces(apiKey: string): Promise<string[]> {
  const groups = await prisma.translations.groupBy({
    by: ['namespace'],
    where: { api_key: apiKey },
  });
  return groups
    .map((group) => group.namespace)
    .sort((a, b) => (a === 'default' ? -1 : b === 'default' ? 1 : a.localeCompare(b)));
}

/**
 * In-memory dictionary cache. On a version hit the whole namespace read is skipped:
 * Postgres then serves dictionary rows only after a change, not on every cache-missing GET.
 * Entries are dropped oldest-first past the cap (Map preserves insertion order).
 */
type DictCacheEntry = NamespaceVersion & { rows: DictRow[]; ugcRowsById: Map<number, DictRow> };
const DICT_CACHE_MAX_ENTRIES = 500;
const dictCache = new Map<string, DictCacheEntry>();

function cacheDict(cacheKey: string, entry: DictCacheEntry): DictCacheEntry {
  dictCache.delete(cacheKey);
  dictCache.set(cacheKey, entry);
  if (dictCache.size > DICT_CACHE_MAX_ENTRIES) {
    dictCache.delete(dictCache.keys().next().value!);
  }
  return entry;
}

/**
 * Reads the dictionary rows of one namespace, fetching only the columns actually needed.
 *
 * A single-language GET wants 2 of the 48 language columns, not all of them — but a UGC row
 * must also expose the cell holding its raw origin text, and which column that is varies per
 * row. So the origin languages present are discovered from the first (narrow) read, and only
 * when there are any is a second read issued for the UGC rows alone. Projects without UGC —
 * the overwhelming majority — pay exactly one narrow query.
 */
export async function readDictionaryRows(
  apiKey: string,
  namespace: string,
  langs: readonly string[],
  version: NamespaceVersion,
) {
  const columns = langs.map(langColumnOrUndefined).filter(Boolean) as LangColumn[];
  const cacheKey = [apiKey, namespace, [...columns].sort().join(',')].join(' ');
  const cached = dictCache.get(cacheKey);
  if (cached && cached.count === version.count && cached.maxMs === version.maxMs) {
    return cached;
  }
  const select = {
    id: true,
    source_lang: true,
    source_text: true,
    context: true,
    origin_language: true,
    ...Object.fromEntries(columns.map((column) => [column, true])),
  } as Prisma.TranslationsSelect;

  const where = { api_key: apiKey, namespace };
  const orderBy = { source_text: 'asc' } as const;

  const rows = (await prisma.translations.findMany({ where, select, orderBy })) as DictRow[];

  const originLanguages = new Set<string>();
  for (const row of rows) {
    for (const originLanguage of splitLangList(row.origin_language)) {
      originLanguages.add(originLanguage);
    }
  }
  if (originLanguages.size === 0) {
    return cacheDict(cacheKey, { ...version, rows, ugcRowsById: new Map<number, DictRow>() });
  }

  // Re-read only the UGC rows, adding the columns their raw origin texts live in.
  const originColumns = [...originLanguages].map(langColumnOrUndefined).filter(Boolean) as LangColumn[];
  const ugcRows = (await prisma.translations.findMany({
    where: { ...where, origin_language: { not: '' } },
    select: { ...select, ...Object.fromEntries(originColumns.map((column) => [column, true])) },
    orderBy,
  })) as DictRow[];

  return cacheDict(cacheKey, { ...version, rows, ugcRowsById: new Map(ugcRows.map((row) => [row.id, row])) });
}

/** The raw origin texts a UGC row should also be addressable by. */
function ugcTextsOf(row: DictRow | undefined): string[] {
  if (!row) return [];
  return splitLangList(row.origin_language)
    .filter((originLanguage) => originLanguage && originLanguage !== row.source_lang)
    .map((originLanguage) => {
      const column = langColumnOrUndefined(originLanguage);
      return column ? row[column] : undefined;
    })
    .filter(Boolean) as string[];
}

export function formatI18nDict(
  rows: DictRow[],
  ugcRowsById: Map<number, DictRow>,
  lang: string,
): Translations {
  const column = langColumnOrUndefined(lang);
  const i18nDict: Translations = {};
  for (const row of rows) {
    const suffix = row.context ? `__${row.context}` : '';
    const value = (column ? row[column] : undefined) ?? '';
    i18nDict[`${row.source_text}${suffix}`] = value;
    // UGC rows are also addressable by their raw origin text(s), so SDK lookups keyed by
    // the UGC string resolve in any viewer language (including the primary one).
    for (const ugcText of ugcTextsOf(ugcRowsById.get(row.id))) {
      i18nDict[`${ugcText}${suffix}`] = value;
    }
  }
  return i18nDict;
}

/**
 * The languages a project's all-languages payload carries, as stored v3 codes.
 *
 * The primary language is always emitted, even when the project did not list it in
 * supported_languages. Leaving it empty is only harmless for regular rows, where a
 * missing entry falls back to the key — which IS the primary text. For a UGC row the key
 * is the raw origin text and the primary value is its AI translation, so an empty primary
 * dictionary makes a client render the untranslated origin text to primary-language users.
 */
export function languagesToEmitFor(apiKeyInfos: TranslationsApiKeys, primaryLanguage: string): string[] {
  // a trailing/double comma yields "" — never emit a bucket for it
  const supportedLanguages = splitLangList(apiKeyInfos.supported_languages);
  return supportedLanguages.includes(primaryLanguage)
    ? supportedLanguages
    : [...supportedLanguages, primaryLanguage];
}

export function formatI18nDictForAllTranslations(
  rows: DictRow[],
  ugcRowsById: Map<number, DictRow>,
  languagesToEmit: string[],
  dialect: Dialect,
) {
  const i18nDict = languagesToEmit.reduce((acc, lang) => {
    acc[toWire(lang as V3Lang, dialect)] = {};
    return acc;
  }, {} as Record<string, Translations>);

  for (const row of rows) {
    const suffix = row.context ? `__${row.context}` : '';
    // UGC rows are also addressable by their raw origin text(s) — see formatI18nDict.
    const ugcTexts = ugcTextsOf(ugcRowsById.get(row.id));
    for (const lang of languagesToEmit) {
      // No presence check: i18nDict was seeded by reducing over this same array, so every
      // lang here already has a bucket.
      const bucket = i18nDict[toWire(lang as V3Lang, dialect)];
      const column = langColumnOrUndefined(lang);
      const value = (column ? row[column] : undefined) ?? '';
      bucket[`${row.source_text}${suffix}`] = value;
      for (const ugcText of ugcTexts) {
        bucket[`${ugcText}${suffix}`] = value;
      }
    }
  }
  return i18nDict;
}
