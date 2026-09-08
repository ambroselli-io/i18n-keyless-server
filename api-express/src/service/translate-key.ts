import { encode as encodeGPTTokenizer } from 'gpt-tokenizer';
import type { Translations as TranslationsRow, TranslationsApiKeys } from '@prisma/client';
import dayjs from 'dayjs';
import prisma from '~/prisma';
import { translateWithAI } from '~/utils/aiTranslation';
import {
  langColumn,
  langColumnOrUndefined,
  splitLangList,
  toV3,
  toV3OrUndefined,
  toWire,
  V3_LANGS,
  type Dialect,
  type LangColumn,
  type V3Lang,
  type WireLang,
} from '~/utils/langs';
import {
  rowLimitsError,
  sourceHash,
  toWireRow,
  withReviewed,
  type WireTranslationRow,
} from '~/utils/translation-row';
import {
  mergeSpecs,
  messageSatisfies,
  specError,
  specFromMessage,
  specFromRequest,
  type PluralType,
} from '~/utils/icu-message';

/**
 * One key, translated: the cache-miss → Mistral → row-write flow behind `POST /translate`.
 *
 * Extracted from the controller so the MCP `translate` tool runs the exact same code path
 * (same validation, same UGC handling, same billing) without a loopback HTTP call. The
 * controller parses and answers; this function decides.
 *
 * Inputs arrive in the caller's dialect (`cn` and `zh-Hans` are both accepted) and are
 * canonicalised here, so `cn` from a v2 SDK and `zh-Hans` from an agent land in one column.
 */
export type TranslateKeyInput = {
  apiKeyInfos: TranslationsApiKeys;
  dialect: Dialect;
  key: string;
  context?: string;
  namespace?: string;
  /** The languages the project wants shipped, in the caller's dialect. */
  languages: WireLang[];
  primaryLanguage: WireLang;
  /** UGC flow: the language `key` is written in, when it is not the primary one. */
  originLanguage?: WireLang;
  forceTemporary?: Partial<Record<WireLang, string>>;
  /**
   * Plurals: the key is rendered with `count`, so every cell — the primary language's too —
   * becomes an ICU `plural` (`cardinal`) or `selectordinal` (`ordinal`) message on `count`.
   */
  plural?: PluralType;
  /**
   * Select: the current value of each variable the key is rendered with (`{ gender: "female" }`).
   * Every cell becomes an ICU `select` message naming every value seen so far plus `other`;
   * a new value extends the row.
   */
  select?: Record<string, string>;
};

export type TranslateKeyResult =
  | { ok: true; row: WireTranslationRow }
  | { ok: false; status: 400 | 500; error: string };

/**
 * Runs a first-write that races: between the `findFirst` miss and this `create`, a
 * concurrent request for the same (api_key, source text, context, namespace) may have
 * inserted the row, and the unique index then rejects our insert.
 *
 * Deliberately NOT `upsert`: Prisma's upsert is a read followed by a write, so it leaves
 * exactly the same gap — it only moves the race, it does not close it. The insert is
 * allowed to fail instead, and the loser re-reads the row the winner just wrote.
 *
 * Only a unique-constraint violation (Prisma P2002) is recovered; anything else rethrows.
 * If the re-read finds nothing the error is rethrown too, because then the conflict was
 * not the one we can recover from.
 */
export async function createOrReadExisting<T>(
  create: () => Promise<T>,
  readExisting: () => Promise<T | null>,
): Promise<T> {
  try {
    return await create();
  } catch (error) {
    const isUniqueViolation =
      typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002';
    if (!isUniqueViolation) {
      throw error;
    }
    const existing = await readExisting();
    if (!existing) {
      throw error;
    }
    return existing;
  }
}

export async function translateKey(input: TranslateKeyInput): Promise<TranslateKeyResult> {
  const { apiKeyInfos, dialect, key, context } = input;
  // Everything below speaks the stored dialect only; `cn` and `zh-Hans` are one language
  // from here on.
  const forceTemporary = input.forceTemporary
    ? (Object.fromEntries(
        Object.entries(input.forceTemporary).map(([lang, value]) => [toV3(lang as WireLang), value]),
      ) as Partial<Record<V3Lang, string>>)
    : undefined;
  const supportedLanguages = input.languages.map(toV3);
  const primaryLanguage = toV3(input.primaryLanguage);
  // UGC flow: `key` is written in originLanguage instead of the primary language. Sending
  // the primary language (or nothing) means the regular flow.
  const rawOriginLanguage = input.originLanguage ? toV3(input.originLanguage) : undefined;
  const originLanguage = rawOriginLanguage !== primaryLanguage ? rawOriginLanguage : undefined;
  // "default" = the reserved bucket the client omits on the wire; an explicit "default" collapses here too.
  const namespace = input.namespace || 'default';

  if (typeof key !== 'string' || !key) {
    console.log('Missing translation key in request body.');
    console.log('key', key);
    return { ok: false, status: 400, error: 'Missing translation key in request body.' };
  }
  const limits = rowLimitsError(key, context, namespace);
  if (limits) {
    console.log(limits);
    return { ok: false, status: 400, error: limits };
  }
  const requestedSpec = specFromRequest(input.plural, input.select);
  const specProblem = specError(requestedSpec);
  if (specProblem) {
    return { ok: false, status: 400, error: specProblem };
  }

  console.log('primaryLanguage', primaryLanguage, supportedLanguages);
  const storedPrimaryLanguage = toV3OrUndefined(apiKeyInfos.primary_language);
  if (!apiKeyInfos.primary_language) {
    await prisma.translationsApiKeys.update({
      where: {
        key: apiKeyInfos.key,
      },
      data: {
        primary_language: primaryLanguage,
      },
    });
  } else if (storedPrimaryLanguage !== primaryLanguage) {
    return {
      ok: false,
      status: 400,
      error: `Invalid primary language: ${input.primaryLanguage}, expected ${
        storedPrimaryLanguage ? toWire(storedPrimaryLanguage, dialect) : apiKeyInfos.primary_language
      }`,
    };
  }

  const primaryColumn = langColumn(primaryLanguage);
  // sourceText is the primary-language text used as the row key. In the regular flow it
  // IS the incoming key; in the UGC flow it's the AI translation of the origin-language key.
  let sourceText = key;
  let translation: TranslationsRow | null = null;
  if (originLanguage) {
    // The row is keyed by the primary text, so an already-seen UGC is found through its
    // origin-language cell — only a never-seen UGC pays the origin -> primary AI call.
    translation = await prisma.translations.findFirst({
      where: {
        [langColumn(originLanguage)]: key,
        api_key: apiKeyInfos.key,
        source_lang: primaryLanguage,
        context: context || '',
        namespace,
      },
    });
    if (translation) {
      sourceText = translation.source_text;
    } else {
      const toPrimary = await translateWithAI({
        i18nKeylessApiKey: apiKeyInfos.key,
        key,
        sourceLanguage: originLanguage,
        targetLanguages: [primaryLanguage],
        context,
      });
      if (!toPrimary[primaryLanguage]) {
        return {
          ok: false,
          status: 500,
          error: `Could not translate from ${toWire(originLanguage, dialect)} to ${toWire(
            primaryLanguage,
            dialect,
          )}`,
        };
      }
      sourceText = toPrimary[primaryLanguage]!;
    }
  }
  if (!translation) {
    translation = await prisma.translations.findFirst({
      where: {
        api_key: apiKeyInfos.key,
        source_lang: primaryLanguage,
        source_hash: sourceHash(sourceText),
        source_text: sourceText,
        context: context || '',
        namespace,
      },
    });
  }
  if (!translation) {
    // Reuse text already translated under ANY namespace for this key+context (namespace-agnostic
    // lookup), so growing into namespaces never re-spends on AI for strings we already have.
    const donor = await prisma.translations.findFirst({
      where: {
        api_key: apiKeyInfos.key,
        source_lang: primaryLanguage,
        source_hash: sourceHash(sourceText),
        source_text: sourceText,
        context: context || '',
      },
    });
    const reused: Partial<Record<LangColumn, string>> = {};
    if (donor) {
      for (const lang of V3_LANGS) {
        if (lang === primaryLanguage) continue;
        const column = langColumn(lang);
        if (donor[column]) reused[column] = donor[column]!;
      }
    }
    if (originLanguage) {
      // the origin cell keeps the raw UGC, never an AI translation
      reused[langColumn(originLanguage)] = key;
    }
    const identity = {
      api_key: apiKeyInfos.key,
      source_lang: primaryLanguage,
      source_hash: sourceHash(sourceText),
      source_text: sourceText,
      context: context || '',
      namespace,
    };
    translation = await createOrReadExisting(
      () =>
        prisma.translations.create({
          data: {
            ...identity,
            // the source text also fills its own language column, so every read —
            // primary included — is just t_<lang>, with no special case.
            [primaryColumn]: sourceText,
            last_used_at: dayjs().format('YYYY-MM-DD'),
            origin_language: originLanguage || '',
            ...reused,
          },
        }),
      () => prisma.translations.findFirst({ where: identity }),
    );
  }
  if (originLanguage) {
    // Whether the row was just created or already existed (same primary text reached from a
    // new origin language, or an AI-filled cell matching the UGC), make sure the origin cell
    // holds the raw UGC and the origin is listed in origin_language — the GET endpoints use
    // that list to also emit dictionary entries keyed by the UGC text itself.
    const originList = splitLangList(translation.origin_language);
    const patch: Partial<Record<LangColumn | 'origin_language', string>> = {};
    const originColumn = langColumn(originLanguage);
    if (!translation[originColumn]) {
      patch[originColumn] = key;
    }
    if (!originList.includes(originLanguage)) {
      patch.origin_language = [...originList, originLanguage].join(',');
    }
    if (Object.keys(patch).length > 0) {
      translation = await prisma.translations.update({
        where: {
          id: translation.id,
        },
        data: patch,
      });
    }
  }
  // Plurals / select: the shape the row must have is the union of what it already has (a
  // row keeps its forms even for a caller that does not send them: an older SDK, the MCP
  // tool) and what this request asks for (a new select value extends every cell). When
  // there is one, the primary language is a cell to fill like any other — "1 article" is
  // the model's — and a cell in the wrong shape (plain text from before the option, a
  // select missing the new value) counts as missing.
  const spec = mergeSpecs(specFromMessage(translation[primaryColumn]), requestedSpec);
  const languagesToFill = spec ? [...new Set([...supportedLanguages, primaryLanguage])] : supportedLanguages;
  const translationsToDo: V3Lang[] = [];
  for (const lang of languagesToFill) {
    if (lang === originLanguage) continue; // the origin cell already holds the UGC
    const column = langColumn(lang);
    if (forceTemporary?.[lang]) {
      translation = await prisma.translations.update({
        where: {
          id: translation?.id,
        },
        data: {
          [column]: forceTemporary[lang],
        },
      });
      await prisma.translationsApiKeys.update({
        where: {
          key: apiKeyInfos.key,
        },
        data: {
          supported_languages: supportedLanguages.join(','),
          last_translation_updated_at: `${Date.now()}`,
        },
      });
    } else if (spec ? !messageSatisfies(translation?.[column], spec) : !translation?.[column]) {
      translationsToDo.push(lang);
    }
  }
  console.log('translationsToDo', translationsToDo);
  if (translationsToDo.length > 0) {
    const translations = await translateWithAI({
      i18nKeylessApiKey: apiKeyInfos.key,
      key: sourceText,
      sourceLanguage: primaryLanguage,
      targetLanguages: translationsToDo,
      context,
      format: spec,
    });
    console.log('translations', JSON.stringify(translations, null, 2));
    translation = await prisma.translations.update({
      where: {
        id: translation?.id,
      },
      // The model answers with language codes; drop anything with no column rather
      // than spreading an unknown key into Prisma.
      data: {
        ...Object.fromEntries(
          Object.entries(translations)
            .map(([lang, value]) => [langColumnOrUndefined(lang), value])
            .filter(([column]) => Boolean(column)) as Array<[LangColumn, string]>,
        ),
        // A cell the AI just wrote is a cell no human has read: the review mark goes
        // with the old text.
        reviewed_languages: withReviewed(translation?.reviewed_languages, translationsToDo, false),
      },
    });
    // calculate number of tokens from this translation
    let tokens = 0;
    for (const lang of supportedLanguages) {
      const column = langColumn(lang);
      if (translation[column]) {
        tokens += encodeGPTTokenizer(translation[column]!).length;
      }
    }
    translation = await prisma.translations.update({
      where: {
        id: translation?.id,
      },
      data: {
        llm_tokens: tokens,
      },
    });

    await prisma.translationsApiKeys.update({
      where: {
        key: apiKeyInfos.key,
      },
      data: {
        supported_languages: supportedLanguages.join(','),
        last_translation_updated_at: `${Date.now()}`,
      },
    });
  }
  return { ok: true, row: toWireRow(translation, dialect) };
}
