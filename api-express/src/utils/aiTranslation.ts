import { generateObject } from 'ai';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import prisma from '~/prisma';
import { capture } from '~/third-parties/sentry';
import { isV3Lang, type V3Lang as SupportedLang } from '~/utils/langs';
import { translationModel } from '~/utils/ai-model';
import { REFUSED_FINISH_REASON, refusalReason } from '~/service/ai-status';
import { alertOnProviderChange } from '~/service/alert-webhook';
import {
  hasSpec,
  describePluralCategories,
  repairIcuMessage,
  validateIcuMessage,
  PLURAL_VARIABLE,
  type MessageFormatSpec,
} from '~/utils/icu-message';

interface TranslationParams {
  i18nKeylessApiKey: string;
  key: string;
  sourceLanguage: SupportedLang;
  targetLanguages: SupportedLang[];
  context?: string;
  /**
   * Plurals / select (`utils/icu-message.ts`): the cells become ICU messages. The source
   * language is then a legitimate target — its own forms ("1 article") are the model's —
   * and every answer is validated against the CLDR categories of its language.
   */
  format?: MessageFormatSpec;
}

interface TranslationResult {
  [language: string]: string;
}

/**
 * What the model may answer with. Deliberately loose: a strict `record(string, string)`
 * rejected whole answers whose translations were right but wrapped — `{"fr":{"en":"…"}}`,
 * `{"dictionary":{"de":"…"}}`, a stray `"additionalProperties": false` — and the string
 * then stayed untranslated, failing again on every request. `answerCells` reads the
 * translations out of those shapes; `normaliseCodes` drops everything else.
 */
const translationSchema = z.record(z.string(), z.unknown());

const SYSTEM_PROMPT =
  'You are a translation service. Answer with one flat JSON object: each key is one of the language codes you are asked for, each value is the translated text as a string. No other keys, no nesting.';

/**
 * Names the languages whose bare code is ambiguous to a model.
 *
 * `zh-Hans` and `zh-Hant` are the reason this exists: Simplified and Traditional are not
 * mutually readable, and a prompt that just says "zh-Hant" often comes back Simplified.
 * The regional variants are spelled out for the same reason — asked for `pt-BR` alone a
 * model tends to answer European Portuguese.
 */
const LANG_NAMES: Partial<Record<SupportedLang, string>> = {
  'zh-Hans': 'Chinese (Simplified, as written in mainland China)',
  'zh-Hant': 'Chinese (Traditional, as written in Taiwan and Hong Kong)',
  'pt-BR': 'Brazilian Portuguese',
  pt: 'European Portuguese',
  'es-MX': 'Latin American Spanish',
  es: 'European Spanish',
  'fr-CA': 'Québec French',
  'en-GB': 'British English',
  no: 'Norwegian (Bokmål)',
};

function describeLang(lang: SupportedLang): string {
  const name = LANG_NAMES[lang];
  return name ? `${lang} (${name})` : lang;
}

/**
 * Coalesces concurrent identical translations: when N customer servers all see the same new
 * key at the same time (a deploy, a cache flush), only the first request pays the LLM call —
 * the other N-1 await the same promise. Keyed by everything that shapes the prompt.
 */
const inFlight = new Map<string, Promise<TranslationResult>>();

/**
 * Retry policy. Never pre-limit our own throughput: every call fires immediately and
 * Mistral itself decides what it can take. What Mistral rejects is retried, not dropped:
 *
 * - a rate limit (429) gets the long schedule — during a burst (a chat peak: every message
 *   is a new string) the call waits out the window and then passes, up to ~40s total;
 * - any other transient failure (5xx, network) gets the short schedule.
 *
 * Jitter spreads the retries so a burst does not come back as one synchronized wave.
 */
const RETRY_DELAYS_MS = process.env.NODE_ENV === 'test' ? [0, 0] : [500, 2000];
const RATE_LIMIT_RETRY_DELAYS_MS =
  process.env.NODE_ENV === 'test' ? [0, 0, 0, 0, 0] : [1000, 2000, 5000, 10000, 20000];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const withJitter = (ms: number) => ms + Math.random() * ms * 0.5;

/** The Vercel AI SDK throws APICallError with a statusCode; 429 is Mistral saying "later". */
function isRateLimitError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const statusCode = (error as { statusCode?: number }).statusCode;
  if (statusCode === 429) return true;
  // generateObject wraps the last cause on some paths
  return isRateLimitError((error as { lastError?: unknown }).lastError);
}

export async function translateWithAI(params: TranslationParams): Promise<TranslationResult> {
  const { i18nKeylessApiKey, key, sourceLanguage, targetLanguages, context } = params;
  const format = hasSpec(params.format) ? params.format : undefined;
  // In the plain flow the source language is the key itself; in the format flow the source
  // language needs its own message, so it stays a target when the caller lists it.
  const uniqueTargetLangs = format
    ? [...new Set(targetLanguages)]
    : targetLanguages.filter((lang) => lang !== sourceLanguage);
  if (uniqueTargetLangs.length === 0) {
    return {};
  }
  const coalesceKey = [
    i18nKeylessApiKey,
    sourceLanguage,
    [...uniqueTargetLangs].sort().join(','),
    context ?? '',
    format ? JSON.stringify(format) : '',
    key,
  ].join(' ');
  const existing = inFlight.get(coalesceKey);
  if (existing) return existing;
  const promise = translateWithAIUncoalesced({ ...params, format }, uniqueTargetLangs);
  inFlight.set(coalesceKey, promise);
  promise.then(
    () => inFlight.delete(coalesceKey),
    () => inFlight.delete(coalesceKey),
  );
  return promise;
}

/** The plain prompt: one sentence in, one sentence out per language. */
function plainPrompt(key: string, sourceLanguage: SupportedLang, targets: SupportedLang[], context?: string) {
  return [
    `Translate from ${describeLang(sourceLanguage)} to: ${targets.map(describeLang).join(', ')}.`,
    `Return ONLY a JSON object with these exact language codes as keys and translations as values: ${targets.join(
      ', ',
    )}. Respect the ponctuation.`,
    `Text to translate: "${key}"`,
    context ? (sourceLanguage === 'fr' ? `Context in french: ${context}` : `Context: ${context}`) : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * The format prompt: the template, its variables, and — per language — the exact CLDR
 * categories to write, so the model never has to remember them. The answer is validated
 * against the same list (`validateIcuMessage`).
 */
function formatPrompt(
  key: string,
  sourceLanguage: SupportedLang,
  targets: SupportedLang[],
  format: MessageFormatSpec,
  context?: string,
) {
  const lines: string[] = [];
  lines.push(
    `Localise a user-interface message template written in ${describeLang(sourceLanguage)} into: ${targets
      .map(describeLang)
      .join(', ')}.`,
  );
  if (targets.includes(sourceLanguage)) {
    lines.push(`${sourceLanguage} itself is in the list: the source language needs its own forms too.`);
  }
  lines.push(`Template: "${key}"`);
  if (context) lines.push(`Context: ${context}`);
  lines.push('Variables:');
  if (format.plural) {
    const kind = format.plural === 'ordinal' ? 'selectordinal' : 'plural';
    const perLanguage = targets
      .map((lang) => `${lang}: ${describePluralCategories(lang, format.plural!)}`)
      .join('; ');
    lines.push(
      `- \`${PLURAL_VARIABLE}\`: a number${
        format.plural === 'ordinal' ? ' used as a rank (1st, 2nd, 3rd)' : ''
      }. For every language write an ICU MessageFormat block \`{${PLURAL_VARIABLE}, ${kind}, ...}\` whose branch categories are EXACTLY these, no more, no fewer — ${perLanguage}. The numbers after each category are the numbers it covers: write each branch for those numbers, whatever its name suggests. For example in French, Spanish, Italian, Portuguese and Catalan, \`other\` is the ordinary plural (2, 3, 7 jours) and \`many\` only covers round millions (1 000 000 de jours). Inside a branch write \`{${PLURAL_VARIABLE}}\` where the number goes (never \`#\`, never the number in words); a branch may leave the number out when the language does not need it there (for example "Un article" for one).`,
    );
  }
  for (const [variable, values] of Object.entries(format.select ?? {})) {
    lines.push(
      `- \`${variable}\`: a choice among the values ${values
        .map((value) => `\`${value}\``)
        .join(', ')}. Write \`{${variable}, select, ${values
        .map((value) => `${value} {...}`)
        .join(
          ' ',
        )} other {...}}\`: one complete variant of the message per value — the wording, the agreement and the gender change with the value — plus \`other\`, a neutral form for any other value. Exactly these branches, in every language.`,
    );
  }
  if (format.plural && Object.keys(format.select ?? {}).length > 0) {
    lines.push('Nest the plural block inside each select branch.');
  }
  lines.push(
    'Every other placeholder of the template (like `{name}`) stays exactly as written, in every branch that needs it. Text outside the block may stay outside it. Translate the wording naturally for each language and respect the punctuation.',
  );
  lines.push(
    `Return ONLY a JSON object with these exact language codes as keys and the complete message (the block with its surrounding text) as values: ${targets.join(
      ', ',
    )}.`,
  );
  return lines.join('\n');
}

const EUROS_PER_TOKEN = 0.09 / 1000000;

type ModelResponse = {
  object: Record<string, unknown>;
  response: { modelId: string; id: string; timestamp: Date };
  finishReason: string;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number };
  warnings: unknown;
};

/** One model call, with the retry schedule picked per failure (a 429 gets the long one). */
async function callModelWithRetries(prompt: string): Promise<ModelResponse> {
  const attemptCall = () =>
    generateObject({
      model: translationModel(),
      prompt,
      schema: translationSchema, // Pass the Zod schema
      output: 'object',
      temperature: 0.3,
      system: SYSTEM_PROMPT,
    });
  let lastError: unknown;
  let attempt = 0;
  for (;;) {
    try {
      return (await attemptCall()) as unknown as ModelResponse;
    } catch (error) {
      lastError = error;
      // A wrong key or an empty balance does not heal in 40 seconds: fail now.
      if (refusalReason(error)) throw error;
      const delays = isRateLimitError(error) ? RATE_LIMIT_RETRY_DELAYS_MS : RETRY_DELAYS_MS;
      if (attempt >= delays.length) throw lastError;
      await sleep(withJitter(delays[attempt]));
      attempt++;
    }
  }
}

/** The bookkeeping of one answered call: the LLMRequest row and the project's counters. */
async function recordModelCall(
  i18nKeylessApiKey: string,
  sourceLanguage: SupportedLang,
  targets: SupportedLang[],
  response: ModelResponse,
) {
  await prisma.lLMRequest.create({
    data: {
      apiKey: i18nKeylessApiKey,
      user_request_primary_language: sourceLanguage,
      user_request_target_languages: targets.join(','),
      // the model's answer as parsed, wrapper included: it is JSON by construction
      user_response_object: response.object as Prisma.InputJsonObject,
      modelId: response.response.modelId,
      finishReason: response.finishReason,
      promptTokens: response.usage.promptTokens,
      completionTokens: response.usage.completionTokens,
      totalTokens: response.usage.totalTokens,
      totalEuros: response.usage.totalTokens * EUROS_PER_TOKEN,
      warnings: JSON.stringify(response.warnings),
      response_id: response.response.id,
      response_timestamp: response.response.timestamp,
    },
  });
  await alertOnProviderChange();
  const euros = Math.round(response.usage.totalTokens * EUROS_PER_TOKEN * 100000) / 100000;
  // update the api key with the new consumed tokens
  await prisma.translationsApiKeys.update({
    where: {
      key: i18nKeylessApiKey,
    },
    data: {
      total_consumed_tokens: { increment: response.usage.totalTokens },
      total_consumed_euros: { increment: euros },
      current_month_consumed_tokens: { increment: response.usage.totalTokens },
      current_month_consumed_euros: { increment: euros },
      number_of_requests: { increment: 1 },
      number_of_translations: { increment: targets.length },
    },
  });
}

/**
 * Normalises what the model answered with onto the codes v3 stores.
 *
 * v2 stored Chinese as `cn` and Czech as `cz`, so it had to push the model's own ISO
 * 639-1 `zh` and `cs` back onto those. v3 spells them the model's way, and the remap
 * inverts: `cn` and `cz` are now the aliases, while `zh` — which says nothing about
 * Simplified vs Traditional — is not a language v3 has, so it is resolved to Simplified,
 * the one an unqualified "Chinese" means and the one v2's `cn` column held.
 */
const aliasToSchema: Record<string, SupportedLang> = {
  cs: 'cs',
  cz: 'cs',
  zh: 'zh-Hans',
  cn: 'zh-Hans',
  'zh-hans': 'zh-Hans',
  'zh-cn': 'zh-Hans',
  'zh-hant': 'zh-Hant',
  'zh-tw': 'zh-Hant',
  gr: 'el',
};

function normaliseCodes(translations: Record<string, unknown>): TranslationResult {
  const finalTranslations: TranslationResult = {};
  for (const [rawLang, value] of Object.entries(translations)) {
    const lang = aliasToSchema[rawLang] ?? aliasToSchema[rawLang.toLowerCase()] ?? rawLang;
    // never spread an unknown column into Prisma
    if (!isV3Lang(lang)) continue;
    if (typeof value !== 'string') continue;
    finalTranslations[lang] = value;
  }
  return finalTranslations;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The translations in what the model answered, for the asked targets only. Flat is the
 * norm; when no target sits at the top level, the first nested object that holds one is
 * the answer (the model wrapped it under the source language, or under a name of its own).
 * Never a language that was not asked for: answered `{"fr": "<the English>"}` for fr -> en,
 * the English would otherwise be written into the French cell.
 */
function answerCells(answer: Record<string, unknown>, targets: SupportedLang[]): TranslationResult {
  const onlyTargets = (cells: TranslationResult) => {
    const kept: TranslationResult = {};
    for (const lang of targets) if (cells[lang] !== undefined) kept[lang] = cells[lang];
    return kept;
  };
  const flat = onlyTargets(normaliseCodes(answer));
  if (Object.keys(flat).length > 0) return flat;
  for (const value of Object.values(answer)) {
    if (!isPlainObject(value)) continue;
    const nested = onlyTargets(normaliseCodes(value));
    if (Object.keys(nested).length > 0) return nested;
  }
  return flat;
}

/** Every target whose message is missing or wrong, with the reason worded for the model. */
function formatProblems(
  translations: TranslationResult,
  targets: SupportedLang[],
  format: MessageFormatSpec,
): Array<{ lang: SupportedLang; problem: string }> {
  const problems: Array<{ lang: SupportedLang; problem: string }> = [];
  for (const lang of targets) {
    const text = translations[lang];
    const problem =
      text === undefined ? 'no message for this language' : validateIcuMessage(text, lang, format);
    if (problem) problems.push({ lang, problem });
  }
  return problems;
}

async function translateWithAIUncoalesced(
  { i18nKeylessApiKey, key, sourceLanguage, context, format }: TranslationParams,
  uniqueTargetLangs: SupportedLang[],
): Promise<TranslationResult> {
  const prompt = format
    ? formatPrompt(key, sourceLanguage, uniqueTargetLangs, format, context)
    : plainPrompt(key, sourceLanguage, uniqueTargetLangs, context);

  try {
    const response = await callModelWithRetries(prompt);
    await recordModelCall(i18nKeylessApiKey, sourceLanguage, uniqueTargetLangs, response);
    const finalTranslations = answerCells(response.object, uniqueTargetLangs);
    if (!format) {
      return finalTranslations;
    }

    // The format flow is validated: a wrong set of plural categories would be a Russian
    // that reads badly with no error anywhere. One corrective call for the languages that
    // failed, quoting the reason; then the repair of a merely incomplete plural; then the
    // cell stays empty and Sentry hears about it.
    let problems = formatProblems(finalTranslations, uniqueTargetLangs, format);
    if (problems.length > 0) {
      const failing = problems.map(({ lang }) => lang);
      const retryPrompt = [
        prompt,
        '',
        'Your previous answer had these problems, fix them and answer again for these languages only:',
        ...problems.map(({ lang, problem }) => `- ${lang}: ${problem}`),
        `Return ONLY a JSON object with these keys: ${failing.join(', ')}.`,
      ].join('\n');
      const second = await callModelWithRetries(retryPrompt);
      await recordModelCall(i18nKeylessApiKey, sourceLanguage, failing, second);
      const corrected = answerCells(second.object, failing);
      for (const lang of failing) {
        if (corrected[lang] !== undefined) finalTranslations[lang] = corrected[lang];
      }
      problems = formatProblems(finalTranslations, uniqueTargetLangs, format);
      for (const { lang, problem } of problems) {
        const repaired = finalTranslations[lang]
          ? repairIcuMessage(finalTranslations[lang], lang, format)
          : null;
        if (repaired) {
          finalTranslations[lang] = repaired;
        } else {
          delete finalTranslations[lang];
        }
        capture(new Error(`ICU message rejected for ${lang}: ${problem}`), {
          level: 'warning',
          extra: { i18nKeylessApiKey, sourceLanguage, lang, key, format, repaired: !!repaired },
        });
      }
    }
    return finalTranslations;
  } catch (error: any) {
    console.error('Translation error:', error);
    // The provider's own words, unwrapped from the SDK's "Failed after 3 attempts" when it refused.
    const refusal = refusalReason(error);
    if (!refusal) {
      // A refusal (key, credits, model) is the operator's to fix: it is shown to the
      // instance's admins (service/ai-status.ts), not sent to the maintainer's Sentry.
      // The failure used to be silent ({} returned, empty row left behind). Alert on it:
      // an LLM outage is an incident, not a log line.
      capture(error, {
        extra: { i18nKeylessApiKey, sourceLanguage, targetLanguages: uniqueTargetLangs.join(','), key },
      });
    }
    // Fallback: return original text for all languages

    await prisma.lLMRequest.create({
      data: {
        apiKey: i18nKeylessApiKey,
        user_request_primary_language: sourceLanguage,
        user_request_target_languages: uniqueTargetLangs.join(','),
        error: refusal ?? error.message,
        finishReason: refusal ? REFUSED_FINISH_REASON : null,
        user_response_object: {},
      },
    });
    if (refusal) await alertOnProviderChange();
    return {};
  }
}
