import type { ProjectsResponse, TranslationsResponse } from '@api/src/types/responses';

type Project = ProjectsResponse['data']['projects'][number];
type Translation = TranslationsResponse['data']['translations'][number];

/**
 * Fixtures are deliberately loose about the columns nothing on screen reads.
 *
 * The API row types carry several dozen fields, and spelling all of them out would mean
 * every schema change breaks every test for reasons that have nothing to do with the
 * dashboard. Each factory sets the fields the screens actually render, and the cast covers
 * the rest.
 */
/**
 * Field names are still checked, values are not. `activated_at` is a `Date` on the Prisma
 * row and a string over the wire, and `namespace` is `string | undefined` in the type but
 * arrives as SQL NULL — a test that has to build a `Date` to describe a JSON payload is
 * describing the database, not the screen. A misspelt field name is still a compile error.
 */
type Loose<T> = { [K in keyof T]?: unknown };

export function aProject(overrides: Loose<Project> = {}): Project {
  return {
    key: 'key-default',
    app_name: 'Default App',
    activated_at: '2025-01-05T00:00:00.000Z',
    number_of_translations: 0,
    translations_llm_tokens: 0,
    running_monthly_usage: 0,
    primary_language: 'fr',
    languages: ['fr', 'en'],
    billing_url: null,
    ...overrides,
  } as Project;
}

/** Row fields that are not language codes. Everything else in a row is a translation. */
const ROW_METADATA_KEYS = new Set([
  'id',
  'context',
  'namespace',
  'languages',
  'origin_language',
  'reviewed_languages',
  'source_lang',
  'source_text',
  'created_at',
  'updated_at',
]);

/**
 * Build a translation row the way the v3 API sends one.
 *
 * A real row carries each translation twice: once as a flat key for v2 clients, and once
 * inside `languages`, which is the map the dashboard reads. Indonesian is why — its code
 * is `id`, which collides with the row's own primary key in the flat shape.
 *
 * Tests pass the readable flat form (`{ fr: 'Bonjour', en: 'Hello' }`) and this mirrors it
 * into `languages`, so a test never has to spell the same string twice. Pass `languages`
 * explicitly to override the mirror, for a row where the two shapes deliberately disagree.
 */
export function aTranslation(overrides: Loose<Translation> = {}): Translation {
  const flat: Record<string, unknown> = {
    id: 'translation-default',
    fr: 'Bonjour',
    en: 'Hello',
    context: null,
    namespace: null,
    ...overrides,
  };

  const languages: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(flat)) {
    if (!ROW_METADATA_KEYS.has(field)) languages[field] = value;
  }

  return { ...flat, languages: flat.languages ?? languages } as Translation;
}

/** The payload GET /project answers with. */
export function projectsPayload(projects: Project[]) {
  return { ok: true, data: { projects } };
}

/** The payload GET /project/translations answers with. */
export function translationsPayload({
  translations = [] as Translation[],
  primaryLanguage = 'fr',
  supportedLanguages = ['fr', 'en'],
  apiKeyInfos = aProject(),
} = {}) {
  return {
    ok: true,
    data: { translations, primaryLanguage, supportedLanguages, apiKeyInfos },
  };
}
