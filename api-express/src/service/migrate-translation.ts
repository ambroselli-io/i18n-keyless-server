import type { Translations, TranslationsApiKeys } from '@prisma/client';
import dayjs from 'dayjs';
import prisma from '~/prisma';
import {
  langColumn,
  splitLangList,
  toV3,
  toV3OrUndefined,
  type LangColumn,
  type V3Lang,
  type WireLang,
} from '~/utils/langs';
import { rowLimitsError, sourceHash } from '~/utils/translation-row';
import { createOrReadExisting } from '~/service/translate-key';

/**
 * The import half of a migration off a keyed library: one string the customer already had
 * translated, stored as it is, with no AI call and nothing billed.
 *
 * Deliberately NOT a bulk endpoint. The agent has to read every call site anyway to rewrite
 * it, and each string carries a judgement no batch can make for it: `{{name}}` has to become
 * `{name}`, `key_one` / `key_other` has no keyless equal, and a `<Trans>` with nested JSX is
 * not one string. One string in, one row out, one failure at a time — a batch that dies at
 * item 1400 of 2000 leaves a dictionary nobody can reason about.
 *
 * `sourceText` is the primary-language string, so it is both the row key and the text that
 * replaces the key in the code. That is the whole migration: import here, then delete the key.
 */
export type MigrateTranslationInput = {
  apiKeyInfos: TranslationsApiKeys;
  sourceText: string;
  /** The languages the customer already had, keyed by code, in the caller's dialect. */
  translations: Partial<Record<WireLang, string>>;
  context?: string;
  namespace?: string;
  /** Replace cells that already hold text. Default: what is stored wins. */
  overwrite?: boolean;
};

export type MigrateTranslationResult =
  | {
      ok: true;
      row: Translations;
      created: boolean;
      /** Written by this call. */
      imported: V3Lang[];
      /** Sent, but a cell already held text and `overwrite` was not set. */
      kept: V3Lang[];
      /** Supported by the project and still empty — the SDK translates them on first render. */
      missing: V3Lang[];
      /** Sent, stored, but absent from the project's supported list. */
      notSupported: V3Lang[];
    }
  | { ok: false; status: 400; error: string };

export async function migrateTranslation(input: MigrateTranslationInput): Promise<MigrateTranslationResult> {
  const { apiKeyInfos, sourceText, context, overwrite } = input;
  const namespace = input.namespace || 'default';

  const primaryLanguage = toV3OrUndefined(apiKeyInfos.primary_language);
  if (!primaryLanguage) {
    return {
      ok: false,
      status: 400,
      error:
        'The project has no primary language yet. Call set_project_languages first — the imported strings must be written in it.',
    };
  }
  const limits = rowLimitsError(sourceText, context, namespace);
  if (limits) {
    return { ok: false, status: 400, error: limits };
  }

  // An empty string in a locale file means "not translated yet", not "translated to nothing".
  const incoming = new Map<V3Lang, string>();
  for (const [lang, value] of Object.entries(input.translations)) {
    if (typeof value !== 'string' || value.length === 0) continue;
    incoming.set(toV3(lang as WireLang), value);
  }

  // The primary cell is the source text by construction. A payload that disagrees is an
  // agent that mixed up the two — it would key the row on one string and show another.
  const primaryIncoming = incoming.get(primaryLanguage);
  if (primaryIncoming !== undefined && primaryIncoming !== sourceText) {
    return {
      ok: false,
      status: 400,
      error: `translations.${primaryLanguage} must equal sourceText — the project's primary language IS the source text. Pass the ${primaryLanguage} string as sourceText.`,
    };
  }
  incoming.delete(primaryLanguage);

  const identity = {
    api_key: apiKeyInfos.key,
    source_lang: primaryLanguage,
    source_hash: sourceHash(sourceText),
    source_text: sourceText,
    context: context || '',
    namespace,
  };
  let row = await prisma.translations.findFirst({ where: identity });
  const created = !row;
  if (!row) {
    row = await createOrReadExisting(
      () =>
        prisma.translations.create({
          data: {
            ...identity,
            // Same as the translate flow: the source text fills its own column, so every
            // read is just t_<lang> with no special case for the primary language.
            [langColumn(primaryLanguage)]: sourceText,
            last_used_at: dayjs().format('YYYY-MM-DD'),
            origin_language: '',
            // Nothing was generated, so nothing is billed. Importing a dictionary is free.
            llm_tokens: 0,
          },
        }),
      () => prisma.translations.findFirst({ where: identity }),
    );
  }

  const imported: V3Lang[] = [];
  const kept: V3Lang[] = [];
  const patch: Partial<Record<LangColumn, string>> = {};
  for (const [lang, value] of incoming) {
    const column = langColumn(lang);
    if (row[column] && !overwrite) {
      kept.push(lang);
      continue;
    }
    if (row[column] === value) continue;
    patch[column] = value;
    imported.push(lang);
  }
  if (imported.length > 0) {
    row = await prisma.translations.update({ where: { id: row.id }, data: patch });
    // Devices cache the dictionary against this stamp; an imported language has to reach
    // them the same way a fixed one does.
    await prisma.translationsApiKeys.update({
      where: { key: apiKeyInfos.key },
      data: { last_translation_updated_at: `${Date.now()}` },
    });
  }

  const supported = splitLangList(apiKeyInfos.supported_languages)
    .map(toV3OrUndefined)
    .filter(Boolean) as V3Lang[];
  const missing = supported.filter((lang) => lang !== primaryLanguage && !row![langColumn(lang)]);
  // Stored anyway — the column exists and the text is the customer's. Reported so the agent
  // can widen the project instead of silently shipping a language the SDK never asks for:
  // POST /translate rewrites `supported_languages` from what the client sends, so widening
  // it here would be undone by the next render.
  const notSupported = [...incoming.keys()].filter((lang) => !supported.includes(lang));

  return { ok: true, row, created, imported, kept, missing, notSupported };
}
