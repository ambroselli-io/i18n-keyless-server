import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { Prisma, TranslationsApiKeys } from '@prisma/client';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { APP_STORE_LOCALES, resolveLang, type Lang } from 'i18n-keyless-core';
import prisma from '~/prisma';
import { catchErrors } from '~/middlewares/errors';
import { oauthProvider, type Scope } from '~/service/oauth-provider';
import { mcpUrl } from '~/controllers/oauth';
import { translateKey } from '~/service/translate-key';
import { exportBundle, bundleFiles } from '~/service/bundle';
import {
  addUserToProject,
  deleteTranslation,
  canManageProject,
  overrideTranslation,
  removeUserFromProject,
  setProjectLanguages,
} from '~/service/project-admin';
import { migrateTranslation } from '~/service/migrate-translation';
import { createProject, LicenseRequiredError } from '~/service/project-creation';
import {
  langColumn,
  langColumnOrUndefined,
  splitLangList,
  toV3OrUndefined,
  V3_LANGS,
  type V3Lang,
} from '~/utils/langs';
import { sourceHash, toWireRow } from '~/utils/translation-row';

/**
 * The MCP server: the whole dashboard, as tools, for an agent we do not own.
 *
 * One `McpServer` per request, built inside the handler so every tool closes over the
 * user and the project the token is bound to. Stateless Streamable HTTP: no session id,
 * no SSE stream, JSON in and JSON out. The dialect is always v3 — an MCP client is new by
 * definition. The tools call the same service functions the HTTP routes call; they never
 * loop back through our own API, so MCP traffic is never a monthly active user.
 */

const DIALECT = 'v3' as const;
const LLMS_TXT_URL = 'https://docs.i18n-keyless.com/llms.txt';
const LIST_LIMIT_MAX = 100;

type Grant = { userEmail: string; apiKey: string; scopes: string[] };

const json = (value: unknown): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
});
const text = (value: string): CallToolResult => ({ content: [{ type: 'text', text: value }] });
const fail = (message: string): CallToolResult => ({
  isError: true,
  content: [{ type: 'text', text: message }],
});

const v3Lang = z.enum(V3_LANGS as unknown as [V3Lang, ...V3Lang[]]);

/**
 * A row for an agent: only the languages that hold text. The wire row carries all 48
 * codes, 45 of them null for a typical project — that is 45 useless lines per row in a
 * context window, and `list_translations` returns up to 100 rows.
 */
function compactRow(row: Parameters<typeof toWireRow>[0]) {
  return Object.fromEntries(Object.entries(toWireRow(row, DIALECT)).filter(([, value]) => value !== null));
}

/** Owner or instance admin, as `controllers/project.ts` decides it. */
async function canManage(project: TranslationsApiKeys, email: string) {
  const user = await prisma.user.findUnique({ where: { email } });
  return canManageProject(project, user ?? undefined);
}

/** The project as an agent may see it: never a private key or an email. */
function publicProject(project: TranslationsApiKeys, boundTo?: string) {
  return {
    key: project.key,
    app_name: project.app_name,
    primary_language: toV3OrUndefined(project.primary_language) ?? null,
    supported_languages: splitLangList(project.supported_languages),
    activated: !!project.activated_at && !project.deactivated_at,
    usage: {
      translations: project.number_of_translations,
      llm_tokens: project.translations_llm_tokens,
      llm_tokens_euros: project.translations_tokens_euros,
      monthly_active_users: project.running_monthly_usage,
      monthly_active_users_euros: project.running_monthly_usage_euros,
    },
    last_translation_updated_at: project.last_translation_updated_at,
    ...(boundTo !== undefined ? { bound_to_this_token: project.key === boundTo } : {}),
  };
}

// ---------------------------------------------------------------------------
// llms.txt — fetched from the docs site, cached for an hour, split on headings
// ---------------------------------------------------------------------------

type DocSection = { heading: string; body: string };
let docsCache: { fetchedAt: number; text: string; sections: DocSection[] } | null = null;
const DOCS_TTL_MS = 60 * 60 * 1000;

function splitSections(markdown: string): DocSection[] {
  const sections: DocSection[] = [];
  let current: DocSection | null = null;
  for (const line of markdown.split('\n')) {
    const heading = /^#{2,3} (.+)$/.exec(line);
    if (heading) {
      if (current) sections.push(current);
      current = { heading: heading[1].trim(), body: '' };
    } else if (current) {
      current.body += line + '\n';
    }
  }
  if (current) sections.push(current);
  return sections;
}

export async function loadDocs(fetchImpl: typeof fetch = fetch) {
  if (docsCache && Date.now() - docsCache.fetchedAt < DOCS_TTL_MS) return docsCache;
  const response = await fetchImpl(LLMS_TXT_URL);
  if (!response.ok) throw new Error(`Could not fetch ${LLMS_TXT_URL}: ${response.status}`);
  const markdown = await response.text();
  docsCache = { fetchedAt: Date.now(), text: markdown, sections: splitSections(markdown) };
  return docsCache;
}

function searchDocs(sections: DocSection[], query: string, limit: number) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const scored = sections
    .map((section) => {
      const heading = section.heading.toLowerCase();
      const body = section.body.toLowerCase();
      let score = 0;
      for (const term of terms) {
        if (heading.includes(term)) score += 3;
        score += body.split(term).length - 1;
      }
      return { section, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  return scored.map(({ section }) => ({
    heading: section.heading,
    body: section.body.length > 4000 ? `${section.body.slice(0, 4000)}\n…` : section.body,
  }));
}

// ---------------------------------------------------------------------------
// get_started — the install prompt, with the project filled in
// ---------------------------------------------------------------------------

const FRAMEWORKS = ['react', 'react-native', 'node'] as const;
type Framework = (typeof FRAMEWORKS)[number];

function getStartedText(project: TranslationsApiKeys, framework: Framework) {
  const storedPrimary = toV3OrUndefined(project.primary_language);
  const primary = storedPrimary ?? 'en';
  const noLanguagesYet = storedPrimary
    ? ''
    : `NOTE: this project has no languages yet, so the snippet below assumes English. Ask the user which language the app is written in and which ones to ship, call set_project_languages, then call get_started again.

`;
  const supported = splitLangList(project.supported_languages);
  const languages = JSON.stringify(Array.from(new Set([primary, ...supported])));
  const rules = `Rules:
- Never create translation keys, JSON locale files or a "locales" folder. The source string IS the key.
- Keep every source string written in the primary language (${primary}). Do not translate anything yourself: the server translates at runtime.
- Do not wrap technical strings (route names, ids, enum values, console logs). Only user facing text.
- Long text (a blog post, an article) is allowed, but one markdown block per translation, around 1000 characters each: keep the markdown inside the block, give every block of the document the same context (a one-sentence summary of it) and one namespace per document. A string over 2000 characters is refused.
- The API key below is this project's real public key. Do not replace it with a placeholder.
- The whole documentation is one Markdown file: ${LLMS_TXT_URL} (or call search_docs).`;

  if (framework === 'node') {
    return `${noLanguagesYet}Set up i18n-keyless in this Node.js project.

1. npm install i18n-keyless-node
2. Call init once at boot:

import * as I18nKeyless from "i18n-keyless-node";

I18nKeyless.init({
  API_KEY: "${project.key}",
  languages: { primary: "${primary}", supported: ${languages} },
});

3. Translate every user facing string (emails, push notifications, API messages):

import { awaitForTranslationOrFallbackToOriginal } from "i18n-keyless-node";
const title = await awaitForTranslationOrFallbackToOriginal("Hello {name}", user.lang, { replace: { "{name}": user.name } });

4. Always await it. A call without await triggers rate limit errors. Use awaitForTranslationOrThrow in scripts and build steps when a failed translation must stop the run.

${rules}`;
  }
  const install =
    framework === 'react-native'
      ? `1. npx expo install i18n-keyless-react react-native-mmkv && npx expo prebuild
   (@react-native-async-storage/async-storage works too.)`
      : `1. npm install i18n-keyless-react`;
  const storage = framework === 'react-native' ? 'new MMKV()' : 'window.localStorage';
  const storageImport = framework === 'react-native' ? `import { MMKV } from "react-native-mmkv";\n` : '';
  return `Set up i18n-keyless in this ${
    framework === 'react-native' ? 'React Native / Expo' : 'React'
  } project.

${install}
2. Call init once in the entry file, before the app renders:

import * as I18nKeyless from "i18n-keyless-react";
${storageImport}
I18nKeyless.init({
  API_KEY: "${project.key}",
  storage: ${storage},
  languages: { primary: "${primary}", supported: ${languages} },
});

3. Replace every hardcoded user facing string with <I18nKeylessText>My text</I18nKeylessText> (the alias <T> also works).
   For text inside props (placeholder, aria-label, title), use the useTranslation("My text") hook inside a component,
   and getTranslation("My text") only outside components (loaders, head()).
4. Add a language selector with getSupportedLanguages(), setCurrentLanguage(lang) and useCurrentLanguage().

${rules}`;
}

// ---------------------------------------------------------------------------
// The server
// ---------------------------------------------------------------------------

async function loadProject(apiKey: string) {
  return prisma.translationsApiKeys.findUnique({ where: { key: apiKey } });
}

function has(grant: Grant, scope: Scope) {
  return grant.scopes.includes(scope);
}

export function buildServer(grant: Grant, deps: { fetch?: typeof fetch } = {}) {
  const server = new McpServer(
    { name: 'i18n-keyless', version: '1.0.0' },
    {
      instructions:
        'i18n-keyless: keyless i18n — the source string is the key, translations are made by AI at runtime. ' +
        'This token is bound to one user and one project. Call get_project first to know which, and get_started to install the SDK. ' +
        'Destructive tools require confirm: true.',
    },
  );

  server.registerResource(
    'llms.txt',
    'i18n-keyless://docs/llms.txt',
    {
      title: 'i18n-keyless documentation',
      description: 'The whole documentation in one Markdown file.',
      mimeType: 'text/markdown',
    },
    async (uri) => {
      const docs = await loadDocs(deps.fetch);
      return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text: docs.text }] };
    },
  );

  // ---- i18n:read -----------------------------------------------------------

  if (has(grant, 'i18n:read')) {
    server.registerTool(
      'get_started',
      {
        title: 'Get started',
        description:
          'The install and init instructions for this project, with its public API key, primary language and supported languages already filled in. Follow them.',
        inputSchema: { framework: z.enum(FRAMEWORKS).describe('The stack of the app to set up') },
        annotations: { readOnlyHint: true },
      },
      async ({ framework }) => {
        const project = await loadProject(grant.apiKey);
        if (!project) return fail('Project not found');
        return text(getStartedText(project, framework));
      },
    );

    server.registerTool(
      'search_docs',
      {
        title: 'Search the documentation',
        description:
          'Full-text search over the i18n-keyless documentation (llms.txt). Returns the matching sections.',
        inputSchema: {
          query: z.string().min(1),
          limit: z.number().int().min(1).max(10).optional().describe('Default 5'),
        },
        annotations: { readOnlyHint: true },
      },
      async ({ query, limit }) => {
        const docs = await loadDocs(deps.fetch);
        return json({ sections: searchDocs(docs.sections, query, limit ?? 5) });
      },
    );

    server.registerTool(
      'list_languages',
      {
        title: 'List languages',
        description:
          'The 48 supported language codes with their names and App Store locales. With `query`, resolves a BCP-47 tag (e.g. "pt-BR", "zh") to the supported code it maps to.',
        inputSchema: { query: z.string().optional() },
        annotations: { readOnlyHint: true },
      },
      async ({ query }) => {
        const names = new Intl.DisplayNames(['en'], { type: 'language' });
        const languages = V3_LANGS.map((code) => ({
          code,
          name: names.of(code) ?? code,
          app_store_locale: APP_STORE_LOCALES[code as Lang],
        }));
        if (query) {
          const resolved = resolveLang(query, { supported: V3_LANGS as unknown as readonly Lang[] });
          return json({ query, resolved: resolved ?? null, languages });
        }
        return json({ languages });
      },
    );

    server.registerTool(
      'get_project',
      {
        title: 'Get project',
        description:
          'The project this token is bound to: public key, app name, languages, usage and subscription status.',
        inputSchema: {},
        annotations: { readOnlyHint: true },
      },
      async () => {
        const project = await loadProject(grant.apiKey);
        if (!project) return fail('Project not found');
        const rows = await prisma.translations.count({ where: { api_key: project.key } });
        return json({ ...publicProject(project), translations_count: rows, user: grant.userEmail });
      },
    );

    server.registerTool(
      'list_projects',
      {
        title: 'List projects',
        description:
          'Every project of the signed-in user. Only the one flagged `bound_to_this_token` can be operated with this token; add the MCP server again to operate another one.',
        inputSchema: {},
        annotations: { readOnlyHint: true },
      },
      async () => {
        const memberships = await prisma.userProjects.findMany({
          where: { email: grant.userEmail, TranslationsApiKeys: { activated_at: { not: null } } },
          include: { TranslationsApiKeys: true },
        });
        return json({
          projects: memberships.map((m) => publicProject(m.TranslationsApiKeys, grant.apiKey)),
        });
      },
    );

    server.registerTool(
      'list_translations',
      {
        title: 'List translations',
        description:
          'The translation rows of the project, at most 100 per call; pass the returned `cursor` to continue. `missingOnly` keeps rows where at least one supported language is still empty. Each row is keyed by language code plus `id`, `context`, `namespace`.',
        inputSchema: {
          namespace: z.string().optional(),
          language: v3Lang
            .optional()
            .describe('Only rows where this language is empty (with missingOnly) or present'),
          search: z.string().optional().describe('Substring of the source text'),
          missingOnly: z.boolean().optional(),
          limit: z.number().int().min(1).max(LIST_LIMIT_MAX).optional(),
          cursor: z.number().int().optional().describe('The `cursor` of the previous call'),
        },
        annotations: { readOnlyHint: true },
      },
      async ({ namespace, language, search, missingOnly, limit, cursor }) => {
        const project = await loadProject(grant.apiKey);
        if (!project) return fail('Project not found');
        const take = Math.min(limit ?? 50, LIST_LIMIT_MAX);
        const supported = splitLangList(project.supported_languages)
          .map(langColumnOrUndefined)
          .filter(Boolean) as ReturnType<typeof langColumn>[];
        const where: Prisma.TranslationsWhereInput = {
          api_key: project.key,
          ...(namespace ? { namespace } : {}),
          ...(search ? { source_text: { contains: search, mode: 'insensitive' } } : {}),
          ...(cursor ? { id: { gt: cursor } } : {}),
        };
        if (missingOnly) {
          const columns = language ? [langColumn(language)] : supported;
          where.OR = columns.map((column) => ({ [column]: null }));
        } else if (language) {
          where[langColumn(language)] = { not: null };
        }
        const rows = await prisma.translations.findMany({ where, orderBy: { id: 'asc' }, take: take + 1 });
        const page = rows.slice(0, take);
        return json({
          translations: page.map((row) => ({
            ...compactRow(row),
            context: row.context,
            namespace: row.namespace,
            origin_language: row.origin_language || undefined,
          })),
          cursor: rows.length > take ? page[page.length - 1].id : null,
        });
      },
    );

    server.registerTool(
      'export_bundle',
      {
        title: 'Export the translation bundle',
        description:
          'The precompiled bundle to ship with the app, as files to write under an `i18n-keyless/` directory next to the source: `manifest.json` plus one `<namespace>/<lang>.json` per dictionary. Write every file verbatim, then pass the manifest and a loader to the SDK `bundle` option (see the "Ship translations in the bundle" guide). Re-run it before a release to refresh the files.',
        inputSchema: {
          namespaces: z.array(z.string().min(1)).optional().describe('Default: every namespace of the project'),
        },
        annotations: { readOnlyHint: true },
      },
      async ({ namespaces }) => {
        const project = await loadProject(grant.apiKey);
        if (!project) return fail('Project not found');
        const result = await exportBundle(project, DIALECT, namespaces);
        if (!result.ok) return fail(result.error);
        return json({ directory: 'i18n-keyless', files: bundleFiles(result.bundle) });
      },
    );

    server.registerTool(
      'get_translation',
      {
        title: 'Get translation',
        description: 'One row, addressed by its source text (plus context and namespace).',
        inputSchema: {
          sourceText: z.string().min(1),
          context: z.string().optional(),
          namespace: z.string().optional(),
        },
        annotations: { readOnlyHint: true },
      },
      async ({ sourceText, context, namespace }) => {
        const row = await prisma.translations.findFirst({
          where: {
            api_key: grant.apiKey,
            source_hash: sourceHash(sourceText),
            source_text: sourceText,
            context: context ?? '',
            namespace: namespace || 'default',
          },
        });
        if (!row) return json({ translation: null });
        return json({
          translation: { ...compactRow(row), context: row.context, namespace: row.namespace },
        });
      },
    );
  }

  // ---- i18n:write ----------------------------------------------------------

  if (has(grant, 'i18n:write')) {
    server.registerTool(
      'translate',
      {
        title: 'Translate',
        description:
          'Translate one source string into the project languages (AI, billed as usual) and store the row. Idempotent: an existing row is returned, only missing languages are generated. Use `originLanguage` when the string is user generated content written in a non-primary language. Use `plural` when the string carries a number written as `{count}` ("{count} articles"): every language, the primary one included, gets an ICU plural message with the categories it needs (Russian four, Arabic six), which the SDKs render with `count`. Use `select` for a closed set of values that changes the wording (`{ "gender": "female" }`, one call per value to see): every language gets an ICU select message. `sourceText` is capped at 2000 characters, `context` and `namespace` at 200. Long-form content (a blog post, an article) is supported but is never one call: split the document on its markdown blocks (a heading, a paragraph, a whole list, a quote), aim for 1000 characters a block, keep the markdown inside each block so the formatting survives, call this tool once per block, and pass every block the SAME `context` — one very short summary of the whole document — plus one `namespace` per document (`blog:<slug>`). Never change that summary afterwards: `context` is part of the row identity, so a new one re-translates and re-bills every block. Never send a code fence, a URL or a front-matter key.',
        inputSchema: {
          sourceText: z.string().min(1),
          context: z.string().optional(),
          namespace: z.string().optional(),
          languages: z.array(v3Lang).optional().describe('Defaults to the project supported languages'),
          originLanguage: v3Lang.optional(),
          plural: z
            .enum(['cardinal', 'ordinal'])
            .optional()
            .describe('The text has a `{count}` placeholder: `cardinal` (3 articles) or `ordinal` (3rd)'),
          select: z
            .record(z.string(), z.string())
            .optional()
            .describe('One current value per select variable, e.g. { "gender": "female" }'),
        },
      },
      async ({ sourceText, context, namespace, languages, originLanguage, plural, select }) => {
        const project = await loadProject(grant.apiKey);
        if (!project) return fail('Project not found');
        const primary = toV3OrUndefined(project.primary_language);
        if (!primary) {
          return fail('The project has no primary language yet. Call set_project_languages first.');
        }
        const supported = (
          languages ?? splitLangList(project.supported_languages).map(toV3OrUndefined)
        ).filter(Boolean) as V3Lang[];
        if (supported.length === 0) {
          return fail('The project has no supported languages yet. Call set_project_languages first.');
        }
        const result = await translateKey({
          apiKeyInfos: project,
          dialect: DIALECT,
          key: sourceText,
          context,
          namespace,
          languages: supported,
          primaryLanguage: primary,
          originLanguage,
          plural,
          select,
        });
        if (!result.ok) return fail(result.error);
        return json({
          translation: Object.fromEntries(Object.entries(result.row).filter(([, value]) => value !== null)),
        });
      },
    );

    server.registerTool(
      'override_translation',
      {
        title: 'Override a translation',
        description:
          'Set one language of one row by hand. Every client refetches its dictionary at its next refresh.',
        inputSchema: { id: z.number().int(), language: v3Lang, value: z.string() },
        annotations: { idempotentHint: true },
      },
      async ({ id, language, value }) => {
        const row = await prisma.translations.findFirst({ where: { id, api_key: grant.apiKey } });
        if (!row) return fail(`No translation with id ${id} in this project`);
        const updated = await overrideTranslation({ apiKey: grant.apiKey, id, language, value });
        return json({ translation: compactRow(updated) });
      },
    );

    server.registerTool(
      'migrate_translation',
      {
        title: 'Migrate one translation',
        description:
          'Import one string the project already had translated elsewhere (i18next, react-intl, lingui, next-intl...). No AI call, nothing billed. `sourceText` is the string in the PRIMARY language: it becomes the row key AND the text that replaces the key in the code. `translations` holds the languages you already have, keyed by language code — omit the primary one. Cells that already hold text are kept unless `overwrite: true`; supported languages you do not send are left empty and the SDK translates them at the first render. Call it once per string, then delete the key from the code. Normalise each string first, it is why this is one call per string and not a bulk import: turn `{{name}}` (or `%s`, or `{0}`) into the SDK `{name}` syntax, split `key_one`/`key_other` into two strings, and flatten a `<Trans>` with nested JSX into the sentence it renders.',
        inputSchema: {
          sourceText: z.string().min(1).describe('The string in the project primary language'),
          translations: z
            .record(v3Lang, z.string())
            .describe('Already-translated values, keyed by language code'),
          context: z.string().optional(),
          namespace: z.string().optional(),
          overwrite: z.boolean().optional().describe('Replace cells that already hold text'),
        },
        annotations: { idempotentHint: true },
      },
      async ({ sourceText, translations, context, namespace, overwrite }) => {
        const project = await loadProject(grant.apiKey);
        if (!project) return fail('Project not found');
        const result = await migrateTranslation({
          apiKeyInfos: project,
          sourceText,
          translations,
          context,
          namespace,
          overwrite,
        });
        if (!result.ok) return fail(result.error);
        return json({
          translation: compactRow(result.row),
          created: result.created,
          imported: result.imported,
          kept: result.kept,
          missing: result.missing,
          not_supported: result.notSupported,
        });
      },
    );

    server.registerTool(
      'delete_translation',
      {
        title: 'Delete a translation',
        description:
          'DESTRUCTIVE: deletes one row for every language. The next SDK request for that string translates it again (billed). Requires confirm: true.',
        inputSchema: { id: z.number().int(), confirm: z.boolean().optional() },
        annotations: { destructiveHint: true },
      },
      async ({ id, confirm }) => {
        if (confirm !== true) return fail('Refused: pass confirm: true to delete a translation.');
        const row = await prisma.translations.findFirst({ where: { id, api_key: grant.apiKey } });
        if (!row) return fail(`No translation with id ${id} in this project`);
        await deleteTranslation({ apiKey: grant.apiKey, id });
        return json({ deleted: id });
      },
    );

    server.registerTool(
      'set_project_languages',
      {
        title: 'Set the project languages',
        description:
          'Set the supported languages, and the primary language while the project has no translation yet (after that it is frozen). WARNING: the next SDK request overwrites the supported list with whatever `languages.supported` the client sends — change the app config too.',
        inputSchema: {
          supported: z.array(v3Lang).min(1),
          primary: v3Lang.optional(),
        },
        annotations: { idempotentHint: true },
      },
      async ({ supported, primary }) => {
        const project = await loadProject(grant.apiKey);
        if (!project) return fail('Project not found');
        const result = await setProjectLanguages({
          apiKeyInfos: project,
          languages: supported,
          primaryLanguage: primary,
        });
        if (!result.ok) return fail(result.error);
        return json(publicProject(result.project));
      },
    );
  }

  // ---- i18n:account --------------------------------------------------------

  if (has(grant, 'i18n:account')) {
    server.registerTool(
      'create_project',
      {
        title: 'Create a project',
        description:
          'Create another project on this instance, live at once. Instance admins only: on i18n-keyless.com, projects are created from the website. The new project needs its own MCP connection.',
        inputSchema: {
          app_name: z.string().min(1),
          owner_email: z.string().email().optional().describe('Default: you'),
        },
      },
      async ({ app_name, owner_email }) => {
        const me = await prisma.user.findUnique({ where: { email: grant.userEmail } });
        if (!me?.is_admin) {
          return fail(
            'Only an admin of this instance can create a project. On i18n-keyless.com, create it from the website.',
          );
        }
        try {
          const { project, invitation } = await createProject({
            app_name,
            owner_email: owner_email ?? grant.userEmail,
          });
          return json({ project: publicProject(project), status: 'active', invitation });
        } catch (error) {
          // The free edition runs one project; the message says where to add the licence.
          if (error instanceof LicenseRequiredError) return fail(error.message);
          throw error;
        }
      },
    );

    server.registerTool(
      'invite_member',
      {
        title: 'Invite a member',
        description:
          'Add a person to this project. Returns the invitation message to send them yourself (the instance sends no email); null when they already have an account. Owner or admin only. Requires confirm: true.',
        inputSchema: { email: z.string().email(), confirm: z.boolean().optional() },
      },
      async ({ email, confirm }) => {
        if (confirm !== true) return fail('Refused: pass confirm: true to send an invitation.');
        const project = await loadProject(grant.apiKey);
        if (!project) return fail('Project not found');
        if (!(await canManage(project, grant.userEmail)))
          return fail('Only the project owner or an admin can manage members');
        const result = await addUserToProject({ apiKeyInfos: project, email });
        if (!result.ok) return fail(result.error);
        return json({ invited: email, invitation: result.invitation });
      },
    );

    server.registerTool(
      'remove_member',
      {
        title: 'Remove a member',
        description: 'Remove a person from this project. Owner or admin only. Requires confirm: true.',
        inputSchema: { email: z.string().email(), confirm: z.boolean().optional() },
        annotations: { destructiveHint: true },
      },
      async ({ email, confirm }) => {
        if (confirm !== true) return fail('Refused: pass confirm: true to remove a member.');
        const project = await loadProject(grant.apiKey);
        if (!project) return fail('Project not found');
        if (!(await canManage(project, grant.userEmail)))
          return fail('Only the project owner or an admin can manage members');
        const result = await removeUserFromProject({ apiKeyInfos: project, email });
        if (!result.ok) return fail(result.error);
        return json({ removed: email });
      },
    );
  }

  return server;
}

// ---------------------------------------------------------------------------
// The HTTP endpoint
// ---------------------------------------------------------------------------

const router: express.Router = express.Router();

/** Per token, not per IP: one agent must not consume another's budget. */
const mcpLimiter = rateLimit({
  windowMs: 10 * 1000,
  limit: 60,
  keyGenerator: (req: express.Request) => (req.headers.authorization as string) || req.ip || 'unknown',
  message: { ok: false, error: 'Too many requests, please try again later.', error_code: 'RATE_LIMITED' },
  statusCode: 429,
  standardHeaders: 'draft-7',
  legacyHeaders: true,
});

// The `WWW-Authenticate` challenge names the resource metadata URL, built on the instance's
// public URL — a setting, so the middleware follows it rather than freezing it at import.
let bearerAuth: { url: string; handler: express.RequestHandler } | null = null;
const bearer: express.RequestHandler = (req, res, next) => {
  const url = mcpUrl();
  if (bearerAuth?.url !== url.href) {
    bearerAuth = {
      url: url.href,
      handler: requireBearerAuth({
        verifier: oauthProvider,
        resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(url),
      }),
    };
  }
  bearerAuth.handler(req, res, next);
};

router.post(
  '/',
  mcpLimiter,
  bearer,
  catchErrors(async (req: express.Request, res: express.Response) => {
    const auth = req.auth!;
    const extra = (auth.extra ?? {}) as { userEmail?: string; apiKey?: string };
    if (!extra.userEmail || !extra.apiKey) {
      res.status(401).send({ error: 'invalid_token', error_description: 'Token is not bound to a project' });
      return;
    }
    const server = buildServer({ userEmail: extra.userEmail, apiKey: extra.apiKey, scopes: auth.scopes });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      transport.close().catch(() => undefined);
      server.close().catch(() => undefined);
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }),
);

/**
 * Public tool listing: agents can discover what the MCP server offers before authenticating.
 * Scoped the same way the authenticated server is — every tool is listed with its scope, name,
 * description, and input schema hint.
 */
const PUBLIC_TOOLS = [
  {
    name: 'get_started',
    scope: 'i18n:read',
    description:
      'The install and init instructions for this project, with its public API key, primary language and supported languages already filled in.',
  },
  {
    name: 'search_docs',
    scope: 'i18n:read',
    description: 'Full-text search over the i18n-keyless documentation (llms.txt).',
  },
  {
    name: 'list_languages',
    scope: 'i18n:read',
    description: 'The 48 supported language codes with their names and App Store locales.',
  },
  {
    name: 'get_project',
    scope: 'i18n:read',
    description:
      'The project this token is bound to: public key, app name, languages, usage and subscription status.',
  },
  { name: 'list_projects', scope: 'i18n:read', description: 'Every project of the signed-in user.' },
  {
    name: 'list_translations',
    scope: 'i18n:read',
    description:
      'The translation rows of the project, at most 100 per call; pass the returned cursor to continue.',
  },
  {
    name: 'get_translation',
    scope: 'i18n:read',
    description: 'One row, addressed by its source text (plus context and namespace).',
  },
  {
    name: 'export_bundle',
    scope: 'i18n:read',
    description:
      'The precompiled translation bundle to ship with the app: manifest.json plus one <namespace>/<lang>.json per dictionary.',
  },
  {
    name: 'translate',
    scope: 'i18n:write',
    description:
      'Translate one source string into the project languages (AI, billed as usual) and store the row.',
  },
  { name: 'override_translation', scope: 'i18n:write', description: 'Set one language of one row by hand.' },
  {
    name: 'migrate_translation',
    scope: 'i18n:write',
    description:
      'Import one string the project already had translated elsewhere (no AI call, nothing billed).',
  },
  {
    name: 'delete_translation',
    scope: 'i18n:write',
    description: 'DESTRUCTIVE: deletes one row for every language. Requires confirm: true.',
  },
  {
    name: 'set_project_languages',
    scope: 'i18n:write',
    description:
      'Set the supported languages, and the primary language while the project has no translation yet.',
  },
  {
    name: 'create_project',
    scope: 'i18n:account',
    description: 'Create another project on this instance (admin only).',
  },
  {
    name: 'invite_member',
    scope: 'i18n:account',
    description: 'Add a person to this project. Requires confirm: true.',
  },
  {
    name: 'remove_member',
    scope: 'i18n:account',
    description: 'Remove a person from this project. Requires confirm: true.',
  },
] as const;

router.get('/tools', mcpLimiter, (_req: express.Request, res: express.Response) => {
  res.set('Cache-Control', 'public, max-age=3600');
  res.json({
    name: 'i18n-keyless',
    version: '1.0.0',
    description: 'Keyless i18n — the source string is the key, translations are made by AI at runtime.',
    auth: { type: 'oauth2', authorization_server: '/.well-known/oauth-authorization-server' },
    tools: PUBLIC_TOOLS,
  });
});

// GET /mcp redirects to the public tool listing so agents can discover tools before auth.
router.get('/', (_req, res) => {
  res.redirect(302, '/mcp/tools');
});
router.delete('/', (_req, res) => {
  res.status(405).set('Allow', 'POST').send({ error: 'Method not allowed' });
});

export default router;
