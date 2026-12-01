import { createHash } from 'node:crypto';
import type { Translations } from '@prisma/client';
import {
  type Dialect,
  langColumn,
  splitLangList,
  toV3,
  toWire,
  wireLangs,
  type V3Lang,
  type WireLang,
} from '~/utils/langs';

/**
 * `source_hash` is what the unique index and every lookup are keyed on, because a btree
 * entry caps at 2704 bytes and real source texts already exceed it — they only survive in
 * v2 because Postgres compressed the index tuple.
 *
 * Must stay byte-identical to the backfill in `20260804090000_v3_unified_translations`:
 * `encode(sha256(convert_to(text, 'UTF8')), 'hex')`, i.e. sha256 over the UTF-8 bytes,
 * lower-case hex. Not `text::bytea` — that parser treats a backslash as an escape sequence.
 */
export function sourceHash(sourceText: string): string {
  return createHash('sha256').update(sourceText, 'utf8').digest('hex');
}

/**
 * The one language code that cannot travel in the flat part of the row.
 *
 * v3 added Indonesian, whose code is `id` — which this payload has always used for the row's
 * primary key. The numeric id wins there, because every consumer already depends on it: the
 * dashboard addresses PUT/DELETE by it, and the concurrency tests assert the racers all got
 * the same one.
 *
 * Nothing is lost: `languages` below carries every code, Indonesian included, with no row
 * metadata beside it to collide with. Read languages from there; the flat keys exist so the
 * v2 shape is unchanged for clients that were written against it.
 */
export const LANG_SHADOWED_BY_ROW_ID = 'id';

/**
 * A `Translations` row as v2 put it on the wire: one key per language code, holding the
 * translation, next to the row's metadata.
 *
 * v2 clients never read this object — the SDK only looks at `ok`/`message` — but the
 * dashboard does, and the test suite pins it. Keeping the flat shape means neither has to
 * learn that the storage moved to `t_<lang>` columns.
 */
export type WireTranslationRow = Partial<
  Record<Exclude<WireLang, typeof LANG_SHADOWED_BY_ROW_ID>, string | null>
> & {
  /**
   * Every language, keyed by code, with nothing else in the object — the collision-free
   * place to read a translation from. The flat keys above are the v2 shape, kept as it was.
   */
  languages: Partial<Record<WireLang, string | null>>;
  id: number;
  api_key: string;
  namespace: string;
  context: string;
  source_lang: WireLang;
  source_text: string;
  /** Comma-separated language codes, in this client's dialect. */
  origin_language: string;
  /**
   * Comma-separated language codes, in this client's dialect, whose cell a human reviewed on
   * the dashboard. Cleared per language whenever the AI rewrites the cell.
   */
  reviewed_languages: string;
  llm_tokens: number;
  group: string;
  created_at: Date;
  updated_at: Date;
  last_used_at: string | null;
};

/**
 * Renders a stored row in one client's dialect: v2 gets the 19 codes it knows, with
 * `zh-Hans` spelled `cn` and `cs` spelled `cz`; v3 gets all 48 under their real names.
 *
 * `origin_language` is translated too — it is a list of language codes, and a v2 client that
 * reads `cn` back as `zh-Hans` would not recognise its own UGC.
 */
export function toWireRow(row: Translations, dialect: Dialect): WireTranslationRow {
  // `flat` is the v2 row shape, which cannot carry Indonesian; `languages` carries every
  // code this client knows, Indonesian included.
  const flat: Partial<Record<WireLang, string | null>> = {};
  const languages: Partial<Record<WireLang, string | null>> = {};
  for (const wireLang of wireLangs(dialect)) {
    const value = row[langColumn(toV3(wireLang))];
    languages[wireLang] = value;
    if (wireLang !== LANG_SHADOWED_BY_ROW_ID) {
      flat[wireLang] = value;
    }
  }
  // A project whose primary language predates v2's 19 (or postdates them) still needs its
  // own source text addressable by code.
  const sourceLangOnTheWire = toWire(row.source_lang as V3Lang, dialect);
  if (!(sourceLangOnTheWire in languages)) {
    languages[sourceLangOnTheWire] = row.source_text;
    if (sourceLangOnTheWire !== LANG_SHADOWED_BY_ROW_ID) {
      flat[sourceLangOnTheWire] = row.source_text;
    }
  }

  return {
    ...flat,
    languages,
    id: row.id,
    api_key: row.api_key,
    namespace: row.namespace,
    context: row.context,
    source_lang: sourceLangOnTheWire,
    source_text: row.source_text,
    origin_language: toWireLangList(row.origin_language, dialect),
    reviewed_languages: toWireLangList(row.reviewed_languages, dialect),
    llm_tokens: row.llm_tokens,
    group: row.group,
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_used_at: row.last_used_at,
  };
}

/**
 * Re-spells a stored list of codes for one client. `['zh-Hans','es']` -> `['cn','es']`.
 *
 * Every code in a payload must be in the SAME dialect as the row keys beside it. A response
 * that said `supportedLanguages: ['zh-Hans']` while keying the rows `cn` would send the
 * dashboard looking for a column that is not there.
 */
export function toWireLangs(langs: readonly string[], dialect: Dialect): WireLang[] {
  return langs.map((lang) => toWire(lang as V3Lang, dialect));
}

/**
 * The `reviewed_languages` list of a row after `languages` are marked reviewed (or not).
 * Stored as a comma-separated v3 list, like `origin_language`, in the order the languages
 * were checked. Shared by the review route (a human checks) and `translate-key` (the AI
 * rewrites a cell, which takes the check back).
 */
export function withReviewed(
  current: string | null | undefined,
  languages: readonly V3Lang[],
  reviewed: boolean,
): string {
  const list = splitLangList(current).filter((lang) => reviewed || !languages.includes(lang as V3Lang));
  if (reviewed) {
    for (const lang of languages) {
      if (!list.includes(lang)) list.push(lang);
    }
  }
  return list.join(',');
}

/** Re-spells a stored comma-separated code list for one client. `zh-Hans,es` -> `cn,es`. */
export function toWireLangList(list: string | null | undefined, dialect: Dialect): string {
  return (list || '')
    .split(',')
    .filter(Boolean)
    .map((lang) => toWire(lang as V3Lang, dialect))
    .join(',');
}

/**
 * The three length caps every row identity must respect, in one place.
 *
 * Two of them are a storage rule and one is not. `Translations_identity_key` —
 * `(api_key, source_lang, source_hash, context, namespace)` — is a Postgres B-tree unique
 * index, capped at ~2704 bytes per entry, and `source_hash` is fixed-width: only `context`
 * and `namespace` can overflow it. The budget: api_key (21) + source_lang (<= 7) +
 * source_hash (64) + namespace (200 chars, <= 800 bytes) + tuple and varlena headers
 * (< 50) leaves ~1750 bytes, so `context` is capped at 1000 bytes — counted in UTF-8,
 * because 1000 CJK characters would be 3000 bytes. It used to be 200 characters, which
 * refused real contexts (a screen description plus a style instruction) for no storage
 * reason. Never truncate instead: the context is part of the row's identity.
 *
 * The 2000 on the source text defends nothing in the database — the index never holds the
 * text. It is a quality rule: one request has to stay one small, checkable translation job.
 * Long-form content is supported through it, one markdown block at a time (~1000 chars a
 * block), which is why the message teaches the recipe instead of refusing the use case.
 * Guide: https://docs.i18n-keyless.com/docs/guides/long-form-content
 *
 * Shared by `POST /translate` and the migration import so a string that one accepts is never
 * refused by the other — a half-imported dictionary is worse than a refused one.
 */
/** The cap on `context`, in UTF-8 bytes. See `rowLimitsError`. */
export const MAX_CONTEXT_BYTES = 1000;

export function rowLimitsError(
  sourceText: string,
  context: string | undefined,
  namespace: string,
): string | null {
  if (sourceText.length > 2000) {
    return (
      `Translation key is too long (${sourceText.length} chars, max 2000). Long-form content is supported, ` +
      'but one markdown block at a time (aim for 1000 chars a block): split the document on its blocks ' +
      '(a heading, a paragraph, a list), ' +
      'keep the markdown inside each block, and give every block of the document the same context — a ' +
      'one-sentence summary of it. https://docs.i18n-keyless.com/docs/guides/long-form-content'
    );
  }
  if (typeof context === 'string' && Buffer.byteLength(context, 'utf8') > MAX_CONTEXT_BYTES) {
    return (
      `Translation context is too long (${Buffer.byteLength(context, 'utf8')} bytes in UTF-8, max ` +
      `${MAX_CONTEXT_BYTES}). The context is a hint for the translator and part of the row's identity: ` +
      'one or two sentences are enough.'
    );
  }
  if (namespace.length > 200) {
    return `Namespace is too long (${namespace.length} chars, max 200).`;
  }
  return null;
}
