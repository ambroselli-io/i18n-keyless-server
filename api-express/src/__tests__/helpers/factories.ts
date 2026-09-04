import type { Prisma, Translations } from '@prisma/client';
import prisma from '~/prisma';
import { langColumn, toV3, type LangColumn, type WireLang } from '~/utils/langs';
import { sourceHash, toWireRow, type WireTranslationRow } from '~/utils/translation-row';

let seq = 0;

/**
 * An activated API key — the state `withBearerToken` requires: the row must exist, have
 * `activated_at` set and `deactivated_at` null.
 */
export async function createApiKey(overrides: Partial<Prisma.TranslationsApiKeysUncheckedCreateInput> = {}) {
  seq += 1;
  return prisma.translationsApiKeys.create({
    data: {
      key: `test-key-${seq}`,
      private_key: `test-private-${seq}`,
      email: `owner${seq}@example.com`,
      app_name: `app-${seq}`,
      activated_at: new Date(),
      primary_language: 'fr',
      supported_languages: 'en,es',
      ...overrides,
    },
  });
}

/**
 * A row written the way a client describes it — `{ fr: 'Bonjour', en: 'Hello' }` — rather
 * than the way v3 stores it (`source_lang` / `source_text` / `t_<lang>` columns).
 *
 * The fixtures stay in the language the tests are written in, so a characterisation test
 * still pins the same inputs it did before the storage moved. Language codes are accepted in
 * either dialect: `cn` lands in `t_zh_hans`, exactly as a v2 client's request does.
 */
type RowFixture = {
  context?: string;
  namespace?: string;
  origin_language?: string;
  last_used_at?: string | null;
  llm_tokens?: number;
  group?: string;
} & Partial<Record<string, string | number | null>>;

const METADATA_FIELDS = new Set([
  'context',
  'namespace',
  'origin_language',
  'last_used_at',
  'llm_tokens',
  'group',
]);

export async function createRow(apiKey: string, sourceLang: WireLang, fixture: RowFixture) {
  const source = toV3(sourceLang);
  const sourceText = (fixture[sourceLang] as string) ?? '';
  const languages: Partial<Record<LangColumn, string | null>> = {};
  for (const [field, value] of Object.entries(fixture)) {
    if (METADATA_FIELDS.has(field)) continue;
    languages[langColumn(toV3(field as WireLang))] = value as string | null;
  }
  return prisma.translations.create({
    data: {
      api_key: apiKey,
      source_lang: source,
      source_text: sourceText,
      source_hash: sourceHash(sourceText),
      context: (fixture.context as string) ?? '',
      namespace: (fixture.namespace as string) ?? 'default',
      // the origin list is stored in v3 codes, like everything else
      origin_language: ((fixture.origin_language as string) ?? '')
        .split(',')
        .filter(Boolean)
        .map((lang) => toV3(lang as WireLang))
        .join(','),
      last_used_at: (fixture.last_used_at as string | null) ?? null,
      llm_tokens: (fixture.llm_tokens as number) ?? 0,
      group: (fixture.group as string) ?? '',
      ...languages,
      // the source text fills its own language column too, so reads are branchless
      [langColumn(source)]: sourceText,
    },
  });
}

/** A row whose source language is French — v2's `TranslationsPrimaryFrench`. */
export async function createFrenchRow(apiKey: string, fixture: RowFixture) {
  return createRow(apiKey, 'fr', fixture);
}

/** A row whose source language is English — v2's `TranslationsPrimaryEnglish`. */
export async function createEnglishRow(apiKey: string, fixture: RowFixture) {
  return createRow(apiKey, 'en', fixture);
}

/** Reads back a stored row, addressed by its source text rather than by its hash. */
export async function findRow(where: Prisma.TranslationsWhereInput & { source_text?: string }) {
  const { source_text, ...rest } = where;
  return prisma.translations.findFirst({
    where: source_text === undefined ? rest : { ...rest, source_hash: sourceHash(source_text), source_text },
  });
}

/**
 * The v2-dialect view of a stored row, through the same serializer the API answers a v2
 * client with. Assertions written as `row.cn` therefore fail if that mapping breaks, which
 * is the point — see `v2-wire-contract.test.ts`.
 */
export function asV2Row(row: Translations | null): WireTranslationRow | null {
  return row ? toWireRow(row, 'v2') : null;
}

export const auth = (key: string) => ({ Authorization: `Bearer ${key}` });

/** A dashboard user, plus the JWT the passport 'user' strategy accepts for them. */
export async function createUser(overrides: Partial<Prisma.UserUncheckedCreateInput> = {}) {
  seq += 1;
  return prisma.user.create({
    data: { email: `user${seq}@example.com`, ...overrides },
  });
}

/** Links a dashboard user to a project so project routes authorise them. */
export async function linkUserToProject(email: string, apiKey: string) {
  return prisma.userProjects.create({
    data: { email, translations_api_key: apiKey },
  });
}
