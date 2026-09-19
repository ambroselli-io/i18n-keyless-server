import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { TranslationsApiKeys } from '@prisma/client';
import prisma from '~/prisma';
import { withBearerToken } from '~/middlewares/withBearerToken';
import { translateKey } from '~/service/translate-key';
import { catchErrors } from '~/middlewares/errors';
import type { RequestWithTranslationApiKey, RequestWithTranslationApiKeyAndUniqueId } from '~/types/request';
import versionCheck, { wireDialect } from '~/middlewares/version-check';
import userCount from '~/middlewares/user-count';
import type {
  I18nKeylessAllTranslationsResponse,
  I18nKeylessResponse,
  Translations,
} from 'i18n-keyless-core';
import {
  splitLangList,
  toV3OrUndefined,
  toWire,
  WIRE_LANGS,
  type Dialect,
  type WireLang,
} from '~/utils/langs';
import { sourceHash } from '~/utils/translation-row';
import {
  formatI18nDict,
  formatI18nDictForAllTranslations,
  languagesToEmitFor,
  namespaceVersion,
  readDictionaryRows,
  type NamespaceVersion,
} from '~/service/dictionary';
import { exportBundle, type TranslationBundle } from '~/service/bundle';
import { TranslationResponse } from '~/types/responses';
import { z } from 'zod';

const router: express.Router = express.Router();

/**
 * Rate-limit per project, not per IP: many end users share an IP (offices, CGNAT, one
 * customer's server fleet), and one big customer must not consume the others' budget.
 * The bearer token identifies the tenant before auth even runs; unauthenticated probes
 * fall back to the IP.
 */
const limiterKey = (req: express.Request) => (req.headers.authorization as string) || req.ip || 'unknown';

// The budgets are per PROJECT, so they must absorb a whole fleet at once (every device of
// one app cold-starting during a peak shares one budget — the old per-IP number of 100
// would 429 a launch). They exist to stop a runaway loop, not to meter normal traffic.
const getLimiter = rateLimit({
  windowMs: 10 * 1000, // 10 seconds
  limit: 20000, // per api key: 2000 dictionary reads/s absorbs a fleet-wide cold start
  keyGenerator: limiterKey,
  message: { ok: false, error: 'Too many requests, please try again later.', error_code: 'RATE_LIMITED' },
  statusCode: 429,
  standardHeaders: 'draft-7',
  legacyHeaders: true,
});

/**
 * An empty payload keyed the way this client expects, for the two answers a project with no
 * usable primary language gets. There is no primary bucket to add here — by definition.
 */
function emptyAllTranslations(apiKeyInfos: TranslationsApiKeys, dialect: Dialect) {
  return formatI18nDictForAllTranslations(
    [],
    new Map(),
    splitLangList(apiKeyInfos.supported_languages),
    dialect,
  );
}

/**
 * Per-namespace delta cursor: true when the client is fresher than this namespace's most
 * recent change (+10min buffer to avoid client/server races), so the payload can be skipped.
 */
function clientIsFresh(version: NamespaceVersion, lastRefresh: number) {
  if (!lastRefresh) return false;
  return lastRefresh >= version.maxMs + 1000 * 60 * 10;
}

/**
 * HTTP-standard freshness on the GET endpoints: the ETag is the namespace version (plus
 * everything else that shapes the body — dialect and requested language), so any HTTP cache
 * or an `If-None-Match` client revalidates without a body, and without a namespace read.
 * `last_refresh` keeps working in parallel for the SDKs already in the wild.
 */
function handleEtag(
  req: express.Request,
  res: express.Response,
  version: NamespaceVersion,
  dialect: Dialect,
  lang: string,
): boolean {
  const etag = `W/"${version.count}-${version.maxMs}-${dialect}-${lang}"`;
  res.set('ETag', etag);
  res.set('Cache-Control', 'private, max-age=60');
  if (req.headers['if-none-match'] === etag) {
    res.status(304).end();
    return true;
  }
  return false;
}

router.get(
  '/',
  getLimiter,
  versionCheck,
  withBearerToken,
  userCount('all-translations'),
  catchErrors(
    async (
      req: RequestWithTranslationApiKeyAndUniqueId,
      res: express.Response<I18nKeylessAllTranslationsResponse>,
      next: express.NextFunction,
    ) => {
      const apiKeyInfos = req.apiKeyInfos;
      const dialect = wireDialect(req);
      const namespace = (req.query.namespace as string) || 'default';
      const lastRefresh = req.query.last_refresh ? Number(req.query.last_refresh as string) : 0;
      if (!apiKeyInfos.primary_language) {
        // no translation yet
        res.status(200).send({
          ok: true,
          data: {
            translations: emptyAllTranslations(apiKeyInfos, dialect),
            uniqueId: req.unique_id,
            lastRefresh: null,
          },
          error: '',
          message: '',
        });
        return;
      }
      const primaryLanguage = toV3OrUndefined(apiKeyInfos.primary_language);
      if (!primaryLanguage) {
        res.status(400).send({
          ok: false,
          error: `Invalid primary language: ${apiKeyInfos.primary_language}`,
          data: {
            translations: emptyAllTranslations(apiKeyInfos, dialect),
            uniqueId: req.unique_id,
            lastRefresh: null,
          },
          message: '',
        });
        return;
      }

      const languagesToEmit = languagesToEmitFor(apiKeyInfos, primaryLanguage);
      const version = await namespaceVersion(apiKeyInfos.key, namespace);
      if (handleEtag(req, res, version, dialect, 'all')) return;
      if (clientIsFresh(version, lastRefresh)) {
        res.status(200).send({
          ok: true,
          data: {
            translations: formatI18nDictForAllTranslations([], new Map(), languagesToEmit, dialect),
            uniqueId: req.unique_id,
            lastRefresh: `${Date.now()}`,
          },
          error: '',
          message: '',
        });
        return;
      }
      const { rows, ugcRowsById } = await readDictionaryRows(
        apiKeyInfos.key,
        namespace,
        languagesToEmit,
        version,
      );
      res.status(200).send({
        ok: true,
        data: {
          translations: formatI18nDictForAllTranslations(rows, ugcRowsById, languagesToEmit, dialect),
          uniqueId: req.unique_id,
          lastRefresh: `${Date.now()}`,
        },
        error: '',
        message: '',
      });
      return;
    },
  ),
);

/**
 * The precompiled bundle (`service/bundle.ts`): every namespace and every enabled language
 * in one answer, with the cursor a client seeds its store with. Read by a build step and by
 * the MCP `export_bundle` tool, not by an app at runtime — so it counts no user. Declared
 * before `/:lang`, which would otherwise swallow the path.
 */
router.get(
  '/bundle',
  getLimiter,
  versionCheck,
  withBearerToken,
  catchErrors(
    async (
      req: RequestWithTranslationApiKey,
      res: express.Response<{ ok: boolean; data: TranslationBundle | null; error: string; message: string }>,
    ) => {
      // A namespace list, not a language list: no dialect mapping applies to it.
      const namespaces =
        typeof req.query.namespace === 'string' ? req.query.namespace.split(',').filter(Boolean) : [];
      const result = await exportBundle(req.apiKeyInfos, wireDialect(req), namespaces);
      if (!result.ok) {
        res.status(result.status).send({ ok: false, data: null, error: result.error, message: '' });
        return;
      }
      res.set('Cache-Control', 'no-store');
      res.status(200).send({ ok: true, data: result.bundle, error: '', message: '' });
    },
  ),
);

router.get(
  '/:lang',
  getLimiter,
  versionCheck,
  withBearerToken,
  userCount('translations'),
  catchErrors(
    async (
      req: RequestWithTranslationApiKeyAndUniqueId,
      res: express.Response<I18nKeylessResponse>,
      next: express.NextFunction,
    ) => {
      const apiKeyInfos = req.apiKeyInfos;
      const dialect = wireDialect(req);
      // The requested language arrives in the client's own dialect: `cn` from a v2 client
      // is the same column as `zh-Hans` from a v3 one.
      const lang = toV3OrUndefined(req.params.lang as string) ?? (req.params.lang as string);
      const namespace = (req.query.namespace as string) || 'default';
      const lastRefresh = req.query.last_refresh ? Number(req.query.last_refresh as string) : 0;
      if (!apiKeyInfos.primary_language) {
        // no translation yet
        res.status(200).send({
          ok: true,
          data: {
            translations: {},
            uniqueId: req.unique_id,
            lastRefresh: null,
          },
          error: '',
          message: '',
        });
        return;
      }
      const primaryLanguage = toV3OrUndefined(apiKeyInfos.primary_language);
      if (!primaryLanguage) {
        res.status(400).send({
          ok: false,
          error: `Invalid primary language: ${apiKeyInfos.primary_language}`,
          data: {
            translations: {},
            uniqueId: req.unique_id,
            lastRefresh: null,
          },
          message: '',
        });
        return;
      }
      const version = await namespaceVersion(apiKeyInfos.key, namespace);
      if (handleEtag(req, res, version, dialect, lang)) return;
      if (clientIsFresh(version, lastRefresh)) {
        res.status(200).send({
          ok: true,
          data: {
            translations: {},
            uniqueId: req.unique_id,
            lastRefresh: `${Date.now()}`,
          },
          error: '',
          message: '',
        });
        return;
      }
      const { rows, ugcRowsById } = await readDictionaryRows(apiKeyInfos.key, namespace, [lang], version);
      res.status(200).send({
        ok: true,
        data: {
          translations: formatI18nDict(rows, ugcRowsById, lang),
          uniqueId: req.unique_id,
          lastRefresh: `${Date.now()}`,
        },
        error: '',
        message: '',
      });
      return;
    },
  ),
);

const postLimiter = rateLimit({
  windowMs: 1 * 1000, // 1 second
  limit: 10000, // per api key, per second: burst guard against a runaway loop
  keyGenerator: limiterKey,
  message: { ok: false, error: 'Too many requests, please try again later.', error_code: 'RATE_LIMITED' },
  statusCode: 429,
  standardHeaders: 'draft-7',
  legacyHeaders: true,
});

const postLimiter2 = rateLimit({
  windowMs: 10 * 1000, // 10 seconds
  limit: 10000, // per api key: 1000 new keys/s sustained — a UGC peak fits, a loop does not
  keyGenerator: limiterKey,
  message: { ok: false, error: 'Too many requests, please try again later.', error_code: 'RATE_LIMITED' },
  statusCode: 429,
  standardHeaders: 'draft-7',
  legacyHeaders: true,
});

router.post(
  '/last-used-translations',
  postLimiter,
  postLimiter2,
  versionCheck,
  withBearerToken,
  userCount('translate'),
  catchErrors(
    async (req: RequestWithTranslationApiKey, res: express.Response, next: express.NextFunction) => {
      const apiKeyInfos = req.apiKeyInfos;
      const dialect = wireDialect(req);
      const body = req.body as {
        primaryLanguage: string;
        // clients < 2.4.1 send a flat map; clients >= 2.4.1 send it keyed by namespace.
        translationsUsage?: Record<string, string>;
        translationsUsageByNamespace?: Record<string, Record<string, string>>;
      };
      const primaryLanguage = toV3OrUndefined(body.primaryLanguage);
      const storedPrimaryLanguage = toV3OrUndefined(apiKeyInfos.primary_language);

      if (!primaryLanguage || storedPrimaryLanguage !== primaryLanguage) {
        res.status(400).send({
          ok: false,
          error: `Invalid primary language: ${body.primaryLanguage}, expected ${
            storedPrimaryLanguage ? toWire(storedPrimaryLanguage, dialect) : apiKeyInfos.primary_language
          }`,
          data: {
            translation: null,
          },
          message: '',
        });
        return;
      }
      // Normalize both wire shapes to { namespace -> { key__context -> date } }.
      // New (>=2.4.1): translationsUsageByNamespace. Legacy (<2.4.1): flat translationsUsage => "default".
      const usageByNamespace: Record<string, Record<string, string>> = body.translationsUsageByNamespace
        ? body.translationsUsageByNamespace
        : { default: body.translationsUsage || {} };
      // One statement per (namespace, date) group instead of one round trip per key: all
      // keys stamped with the same date land in a single `updateMany` with an OR list
      // (chunked to keep the statement bounded). An unknown key is a no-op clause.
      const groups = new Map<
        string,
        { namespace: string; lastUsedAt: string; keys: Array<{ sourceText: string; context: string }> }
      >();
      for (const [rawNamespace, translationsUsage] of Object.entries(usageByNamespace)) {
        const namespace = rawNamespace || 'default';
        for (const [translation, lastUsedAt] of Object.entries(translationsUsage)) {
          let [sourceText, context] = translation.split('__');
          if (!sourceText) continue;
          if (!context) context = '';
          const groupKey = `${namespace}\u0000${lastUsedAt}`;
          const group = groups.get(groupKey) ?? { namespace, lastUsedAt, keys: [] };
          group.keys.push({ sourceText, context });
          groups.set(groupKey, group);
        }
      }
      const CHUNK = 200;
      for (const { namespace, lastUsedAt, keys } of groups.values()) {
        for (let i = 0; i < keys.length; i += CHUNK) {
          const chunk = keys.slice(i, i + CHUNK);
          try {
            // stamp last_used on the exact per-namespace rows (key, context, namespace).
            await prisma.translations.updateMany({
              where: {
                api_key: apiKeyInfos.key,
                source_lang: primaryLanguage,
                namespace,
                OR: chunk.map(({ sourceText, context }) => ({
                  source_hash: sourceHash(sourceText),
                  source_text: sourceText,
                  context,
                })),
              },
              data: {
                last_used_at: lastUsedAt,
              },
            });
          } catch (error) {
            console.error(error);
            console.log({ api_key: apiKeyInfos.key, namespace, lastUsedAt, keys: chunk.length });
          }
        }
      }
      res.status(200).send({
        ok: true,
        error: '',
        message: '',
      });
      return;
    },
  ),
);

/**
 * Both dialects are accepted here and canonicalised right after. Validating against
 * `AVAILABLE_LANGS` instead would 400 every v2 client the moment the core package is bumped,
 * because `cn` and `cz` stop existing in it.
 */
const wireLang = z.enum(WIRE_LANGS as [WireLang, ...WireLang[]]);

const postTranslationsZodSchema = z.object({
  key: z.string(),
  context: z.string().optional(),
  namespace: z.string().optional(),
  forceTemporary: z.record(wireLang, z.string()).optional(),
  languages: z.array(wireLang),
  // Any of the 48 can be the language a project is written in — in v2 this was pinned to
  // 'fr' | 'en', because the primary language chose the table.
  primaryLanguage: wireLang,
  originLanguage: wireLang.optional(),
  // plurals / select (utils/icu-message.ts): the finer rules (names, caps) are the service's
  plural: z.enum(['cardinal', 'ordinal']).optional(),
  select: z.record(z.string(), z.string()).optional(),
});

router.post(
  '/',
  postLimiter,
  postLimiter2,
  versionCheck,
  withBearerToken,
  userCount('translate'),
  catchErrors(
    async (
      req: RequestWithTranslationApiKey,
      res: express.Response<TranslationResponse>,
      next: express.NextFunction,
    ) => {
      const apiKeyInfos = req.apiKeyInfos;
      const dialect = wireDialect(req);
      const parsed = postTranslationsZodSchema.safeParse(req.body);
      if (!parsed.success) {
        console.log('Invalid request body');
        console.log('parsed', parsed);
        res
          .status(400)
          .send({ ok: false, error: 'Invalid request body', data: { translation: null }, message: '' });
        return;
      }
      const body = parsed.data;
      console.log('body', body);
      // The whole flow lives in the service so the MCP `translate` tool shares it.
      const result = await translateKey({
        apiKeyInfos,
        dialect,
        key: body.key,
        context: body.context,
        namespace: body.namespace,
        languages: body.languages,
        primaryLanguage: body.primaryLanguage,
        originLanguage: body.originLanguage,
        forceTemporary: body.forceTemporary,
        plural: body.plural,
        select: body.select,
      });
      if (!result.ok) {
        res
          .status(result.status)
          .send({ ok: false, error: result.error, data: { translation: null }, message: '' });
        return;
      }
      res.status(200).send({
        ok: true,
        data: { translation: result.row },
        error: '',
        message: '',
      });
      return;
    },
  ),
);

export default router;
