import express from 'express';
import passport from 'passport';
import type { TranslationsApiKeys } from '@prisma/client';
import { encode as encodeGPTTokenizer } from 'gpt-tokenizer';
import { rateLimit } from 'express-rate-limit';
import { catchErrors } from '~/middlewares/errors';
import prisma from '~/prisma';
import { RequestWithUser } from '~/types/request';
import { ProjectsResponse } from '~/types/responses';
import { Lang } from 'i18n-keyless-core';
import {
  langColumn,
  langColumnOrUndefined,
  splitLangList,
  toV3,
  toWire,
  toV3OrUndefined,
  WIRE_LANGS,
  type Dialect,
  type LangColumn,
  type V3Lang,
  type WireLang,
} from '~/utils/langs';
import { toWireLangs, toWireRow } from '~/utils/translation-row';
import { wireDialect } from '~/middlewares/version-check';
import dayjs from 'dayjs';
import { withBearerToken } from '~/middlewares/withBearerToken';
import type { RequestWithUserAndApiKey } from '~/types/request';
import { ProjectLanguagesResponse, TranslationsResponse } from '~/types/responses';
import {
  addUserToProject,
  canManageProject,
  deleteTranslation,
  memberOf,
  overrideTranslation,
  projectLanguages,
  removeUserFromProject,
  setProjectLanguages,
  setTranslationsReviewed,
} from '~/service/project-admin';
import { createProject, setProjectActive } from '~/service/project-creation';
import { z } from 'zod';

const router: express.Router = express.Router();

const authenticated = passport.authenticate('user', { session: false, failWithError: true });

/** Instance admins only: the first account, and whoever an admin promoted. */
function adminOnly(req: express.Request, res: express.Response, next: express.NextFunction) {
  const user = (req as RequestWithUser).user;
  if (!user?.is_admin) {
    res.status(403).send({ ok: false, error: 'Admins only', data: {}, message: '' });
    return;
  }
  next();
}

/**
 * A new project, live at once. Admins create them for themselves or, with `owner_email`,
 * for someone else — the shop does this for its customers. A new owner gets an invitation
 * (the set-password link) in the answer; the product sends no email.
 */
router.post(
  '/',
  authenticated,
  adminOnly,
  catchErrors(async (req: RequestWithUser, res: express.Response) => {
    const app_name = typeof req.body.app_name === 'string' ? req.body.app_name.trim() : '';
    const owner_email =
      typeof req.body.owner_email === 'string' && req.body.owner_email.trim()
        ? req.body.owner_email.trim()
        : req.user!.email;
    if (!app_name) {
      res.status(400).send({ ok: false, error: 'Missing app_name', data: {}, message: '' });
      return;
    }
    // The dashboard renders this as a link: only an absolute http(s) URL, or nothing.
    const billing_url = typeof req.body.billing_url === 'string' ? req.body.billing_url.trim() : '';
    if (billing_url && !/^https?:\/\//.test(billing_url)) {
      res
        .status(400)
        .send({ ok: false, error: 'billing_url must be an absolute http(s) URL', data: {}, message: '' });
      return;
    }
    const { project, invitation } = await createProject({
      app_name,
      owner_email,
      billing_url: billing_url || null,
    });
    res.status(200).send({ ok: true, data: { project, invitation }, error: '', message: '' });
  }),
);

/**
 * Pause or resume a project. Admins only. The key comes as a bearer, like everywhere else,
 * but resolved here rather than by `withBearerToken`, which refuses a paused key — the
 * very one this route resumes.
 */
router.put(
  '/status',
  authenticated,
  adminOnly,
  catchErrors(async (req: RequestWithUser, res: express.Response) => {
    const key = req.headers.authorization?.split(' ')[1];
    const project = key ? await prisma.translationsApiKeys.findUnique({ where: { key } }) : null;
    if (!project) {
      res.status(404).send({ ok: false, error: 'Project not found', data: {}, message: '' });
      return;
    }
    if (typeof req.body.active !== 'boolean') {
      res.status(400).send({ ok: false, error: 'Missing active', data: {}, message: '' });
      return;
    }
    const updated = await setProjectActive(project, req.body.active);
    res.status(200).send({ ok: true, data: { project: updated }, error: '', message: '' });
  }),
);

const rootLimiter = rateLimit({
  windowMs: 1 * 1000, // 1 seconds
  limit: 2, // Limit each IP to 2 requests per `window`.
  // identifier: (req: RequestWithTranslationApiKey) => req.apiKeyInfos.key || req.ip,
  message: 'Too many requests, please try again later.',
  statusCode: 429,
});

router.get(
  '/',
  rootLimiter,
  passport.authenticate('user', { session: false, failWithError: true }),
  catchErrors(
    async (req: RequestWithUser, res: express.Response<ProjectsResponse>, next: express.NextFunction) => {
      const userProjects = await prisma.userProjects.findMany({
        where: {
          email: req.user?.email!,
          TranslationsApiKeys: {
            activated_at: {
              not: null,
            },
          },
        },
        include: {
          TranslationsApiKeys: true,
        },
      });

      for (const userProject of userProjects) {
        const project = userProject.TranslationsApiKeys;
        const primary = toV3OrUndefined(project.primary_language);
        let numberOfTranslations = project.number_of_translations;
        let llmTokens = project.translations_llm_tokens;
        let doubleCheckedNumberOfTranslations = 0;
        let doubleCheckedLLmTokens = 0;
        if (primary) {
          const allTranslationsFromDb = await prisma.translations.findMany({
            where: {
              api_key: project.key,
              source_lang: primary,
              last_used_at: {
                gte: dayjs().subtract(30, 'day').format('YYYY-MM-DD'),
              },
            },
          });

          const uniqueTranslations: typeof allTranslationsFromDb = [];
          const seen = new Set<string>();
          for (const translation of allTranslationsFromDb) {
            const primaryValue = translation.source_text;
            const contextValue = translation.context;
            // Inspired by frontend: duplicates have same primaryValue and contextValue, and primaryValue is not empty
            const key = `${primaryValue}#${contextValue}`;
            if (primaryValue && primaryValue !== '' && !seen.has(key)) {
              uniqueTranslations.push(translation);
              seen.add(key);
            } else {
              await prisma.translations.delete({
                where: { id: translation.id, api_key: project.key },
              });
            }
          }

          doubleCheckedNumberOfTranslations = uniqueTranslations.length;
          for (const translation of uniqueTranslations) {
            for (const lang of splitLangList(project.supported_languages)) {
              const column = langColumnOrUndefined(lang);
              if (column && translation[column] !== null && translation[column] !== undefined) {
                doubleCheckedLLmTokens += encodeGPTTokenizer(translation[column]!).length;
              }
            }
            if (translation.context) {
              doubleCheckedLLmTokens += encodeGPTTokenizer(translation.context).length;
            }
          }
          if (llmTokens !== doubleCheckedLLmTokens) {
            console.log('llmTokens', llmTokens);
            console.log('doubleCheckedLLmTokens', doubleCheckedLLmTokens);
          }
        }
        const activatedDay = Math.min(dayjs(project.activated_at).date(), 28);
        const today = dayjs();
        const currentMonthStart =
          today.date() >= activatedDay
            ? dayjs(`${today.year()}-${today.month() + 1}-${activatedDay}`)
            : dayjs(`${today.year()}-${today.month()}-${activatedDay}`);
        console.log('currentMonthStart', currentMonthStart.toDate());
        const numberOfUsage = await prisma.usage.count({
          where: {
            translations_api_key: project.key,
            translations_req: {
              not: 0,
            },
          },
        });
        const running_monthly_usage = await prisma.usage.count({
          where: {
            translations_api_key: project.key,
            translations_req: {
              not: 0,
            },
            updated_at: {
              gte: currentMonthStart.toDate(),
            },
          },
        });
        await prisma.translationsApiKeys.update({
          where: { key: project.key },
          data: {
            number_of_translations: doubleCheckedNumberOfTranslations,
            number_of_usage: numberOfUsage,
            translations_llm_tokens: doubleCheckedLLmTokens,
            // 0.0001€ per token
            translations_tokens_euros: doubleCheckedLLmTokens * 0.0001,
            running_monthly_usage: running_monthly_usage,
            // one monthly active user is one token so 0.0001€ per user
            running_monthly_usage_euros: running_monthly_usage * 0.0001,
          },
        });
      }

      const latestProjects = await prisma.userProjects
        .findMany({
          where: {
            email: req.user?.email!,
            TranslationsApiKeys: {
              activated_at: {
                not: null,
              },
            },
          },
          include: {
            TranslationsApiKeys: true,
          },
        })
        .then((userProjects) => {
          return userProjects.map((userProject) => {
            return userProject.TranslationsApiKeys;
          });
        });

      res.status(200).send({ ok: true, data: { projects: latestProjects }, error: '', message: '' });
    },
  ),
);

const getAllLimiter = rateLimit({
  windowMs: 1 * 1000, // 10 seconds
  limit: 5, // Limit each IP to 100 requests per `window` (here, per 15 minutes).
  // identifier: (req: RequestWithTranslationApiKey) => req.apiKeyInfos.key || req.ip,
  message: 'Too many requests, please try again later.',
  statusCode: 429,
});

router.get(
  '/translations',
  getAllLimiter,
  withBearerToken,
  passport.authenticate('user', { session: false, failWithError: true }),
  catchErrors(
    async (
      req: RequestWithUserAndApiKey,
      res: express.Response<TranslationsResponse>,
      next: express.NextFunction,
    ) => {
      const apiKeyInfos = req.apiKeyInfos;
      const userProject = await prisma.userProjects.findFirst({
        where: {
          email: req.user?.email!,
          TranslationsApiKeys: {
            key: apiKeyInfos.key,
            activated_at: {
              not: null,
            },
          },
        },
      });
      if (!userProject) {
        res.status(400).send({
          ok: false,
          error: 'Project not found',
          data: {
            primaryLanguage: apiKeyInfos.primary_language as Lang,
            translations: [],
            supportedLanguages: toWireLangs(splitLangList(apiKeyInfos.supported_languages), wireDialect(req)),
            apiKeyInfos,
          },
          message: '',
        });
        return;
      }
      const dialect = wireDialect(req);
      const primaryLanguage = toV3OrUndefined(apiKeyInfos.primary_language);
      if (!primaryLanguage) {
        res.status(400).send({
          ok: false,
          error: `Invalid primary language: ${apiKeyInfos.primary_language}`,
          data: {
            primaryLanguage: apiKeyInfos.primary_language as Lang,
            translations: [],
            supportedLanguages: toWireLangs(splitLangList(apiKeyInfos.supported_languages), wireDialect(req)),
            apiKeyInfos,
          },
          message: '',
        });
        return;
      }
      const translations = await prisma.translations.findMany({
        where: {
          api_key: req.apiKeyInfos.key,
          source_lang: primaryLanguage,
          last_used_at: {
            gte: dayjs().subtract(30, 'day').format('YYYY-MM-DD'),
          },
        },
        orderBy: {
          source_text: 'asc',
        },
      });
      res.status(200).send({
        ok: true,
        data: {
          primaryLanguage: toWire(primaryLanguage, dialect),
          translations: translations.map((translation) => toWireRow(translation, dialect)),
          supportedLanguages: toWireLangs(splitLangList(apiKeyInfos.supported_languages), wireDialect(req)),
          apiKeyInfos,
        },
        error: '',
        message: '',
      });
      return;
    },
  ),
);

/**
 * Every row of the project, rendered as a downloadable JSON file rather than the
 * `{ ok, data }` envelope every other route answers with — the body IS the file a browser
 * (or `curl -O`) saves. Unlike `GET /translations`, there is NO 30-day window here: an
 * export is a backup, or the way out, and a key that no page asked for this month is still
 * the user's data. `?namespace=` narrows it to one namespace, for a project that groups its
 * keys that way.
 */
router.get(
  '/translations/export',
  getAllLimiter,
  withBearerToken,
  passport.authenticate('user', { session: false, failWithError: true }),
  catchErrors(async (req: RequestWithUserAndApiKey, res: express.Response, next: express.NextFunction) => {
    const apiKeyInfos = req.apiKeyInfos;
    const userProject = await prisma.userProjects.findFirst({
      where: {
        email: req.user?.email!,
        TranslationsApiKeys: {
          key: apiKeyInfos.key,
          activated_at: {
            not: null,
          },
        },
      },
    });
    if (!userProject) {
      res.status(400).send({ ok: false, error: 'Project not found', data: {}, message: '' });
      return;
    }

    const dialect = wireDialect(req);
    const primaryLanguage = toV3OrUndefined(apiKeyInfos.primary_language);
    if (!primaryLanguage) {
      res.status(400).send({
        ok: false,
        error: `Invalid primary language: ${apiKeyInfos.primary_language}`,
        data: {},
        message: '',
      });
      return;
    }

    const namespace = typeof req.query.namespace === 'string' ? req.query.namespace : undefined;
    const translations = await prisma.translations.findMany({
      where: {
        api_key: apiKeyInfos.key,
        source_lang: primaryLanguage,
        ...(namespace ? { namespace } : {}),
      },
      orderBy: {
        source_text: 'asc',
      },
    });

    const filenameSlug =
      (apiKeyInfos.app_name || apiKeyInfos.key)
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'project';

    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${filenameSlug}-translations-${dayjs().format('YYYY-MM-DD')}.json"`,
    );
    res.status(200).send({
      exported_at: new Date().toISOString(),
      primary_language: toWire(primaryLanguage, dialect),
      languages: toWireLangs(splitLangList(apiKeyInfos.supported_languages), dialect),
      translations: translations.map((translation) => toWireRow(translation, dialect)),
    });
  }),
);

const putTranslationsZodSchema = z.object({
  // both dialects, like POST /translate: the dashboard is served to whoever is running.
  language: z.enum(WIRE_LANGS as [WireLang, ...WireLang[]]),
  value: z.string(),
});
//  update one language of a translation
router.put(
  '/translations/:id',
  withBearerToken,
  passport.authenticate('user', { session: false, failWithError: true }),
  catchErrors(async (req: RequestWithUserAndApiKey, res: express.Response, next: express.NextFunction) => {
    const { apiKeyInfos } = req;
    const userProject = await prisma.userProjects.findFirst({
      where: {
        email: req.user?.email!,
        TranslationsApiKeys: {
          key: apiKeyInfos.key,
          activated_at: {
            not: null,
          },
        },
      },
    });
    if (!userProject) {
      res.status(400).send({
        ok: false,
        error: 'Project not found',
        data: {
          primaryLanguage: apiKeyInfos.primary_language as Lang,
          translations: [],
          supportedLanguages: toWireLangs(splitLangList(apiKeyInfos.supported_languages), wireDialect(req)),
          apiKeyInfos,
        },
        message: '',
      });
      return;
    }

    const { id } = req.params as { id: string };
    const parsed = putTranslationsZodSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).send({ ok: false, error: 'Invalid request body', data: {}, message: '' });
      return;
    }
    const { language, value } = parsed.data;

    await overrideTranslation({ apiKey: apiKeyInfos.key, id: Number(id), language, value });
    res.status(200).send({ ok: true, data: {}, error: '', message: '' });
  }),
);

const putReviewZodSchema = z.object({
  languages: z
    .array(z.enum(WIRE_LANGS as [WireLang, ...WireLang[]]))
    .min(1)
    .max(WIRE_LANGS.length),
  reviewed: z.boolean(),
});
/**
 * Human review: mark the cells of one row as checked by a person, or take the mark back.
 * One call covers one language (the checkbox in a cell) or all of them (the "approve row"
 * button of the review mode). Answers the row so the dashboard can show the new state
 * without a refetch. Nothing a client renders changes, so no cache stamp.
 */
router.put(
  '/translations/:id/review',
  withBearerToken,
  passport.authenticate('user', { session: false, failWithError: true }),
  catchErrors(async (req: RequestWithUserAndApiKey, res: express.Response, next: express.NextFunction) => {
    const { apiKeyInfos } = req;
    if (!(await memberOf(apiKeyInfos.key, req.user?.email!))) {
      res.status(400).send({ ok: false, error: 'Project not found', data: {}, message: '' });
      return;
    }
    const parsed = putReviewZodSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).send({ ok: false, error: 'Invalid request body', data: {}, message: '' });
      return;
    }
    const { id } = req.params as { id: string };
    const row = await setTranslationsReviewed({
      apiKey: apiKeyInfos.key,
      id: Number(id),
      languages: parsed.data.languages,
      reviewed: parsed.data.reviewed,
    });
    if (!row) {
      res.status(404).send({ ok: false, error: 'Translation not found', data: {}, message: '' });
      return;
    }
    res.status(200).send({
      ok: true,
      data: { translation: toWireRow(row, wireDialect(req)) },
      error: '',
      message: '',
    });
  }),
);

/**
 * The languages a project is written in and translated into, for the dashboard.
 *
 * `canChangePrimary` is the whole reason this is its own endpoint. The primary language is
 * the `source_lang` of every stored row, and POST /translate 400s a client whose
 * `primaryLanguage` disagrees with it — so it can be chosen while the project is empty, and
 * never again. The count is over the WHOLE table for the key, not the 30-day window the
 * dashboard lists: a row that fell out of that window still pins the primary language.
 */
router.get(
  '/languages',
  withBearerToken,
  passport.authenticate('user', { session: false, failWithError: true }),
  catchErrors(
    async (
      req: RequestWithUserAndApiKey,
      res: express.Response<ProjectLanguagesResponse>,
      next: express.NextFunction,
    ) => {
      const { apiKeyInfos } = req;
      const dialect = wireDialect(req);
      if (!(await memberOf(apiKeyInfos.key, req.user?.email!))) {
        res.status(400).send({
          ok: false,
          error: 'Project not found',
          data: { primaryLanguage: null, supportedLanguages: [], canChangePrimary: false },
          message: '',
        });
        return;
      }
      res.status(200).send({
        ok: true,
        data: await projectLanguages(apiKeyInfos, dialect),
        error: '',
        message: '',
      });
      return;
    },
  ),
);

const putLanguagesZodSchema = z.object({
  // Both dialects, like every other ingress: the dashboard is served to whoever is running,
  // and a v2 browser session still spells Chinese `cn`.
  primaryLanguage: z.enum(WIRE_LANGS as [WireLang, ...WireLang[]]).optional(),
  languages: z.array(z.enum(WIRE_LANGS as [WireLang, ...WireLang[]])).max(WIRE_LANGS.length),
});

/**
 * Set the project's languages from the dashboard.
 *
 * The primary language is only settable while the project holds no translation. After that
 * it is frozen: it is the `source_lang` of every row, and POST /translate rejects a client
 * whose `primaryLanguage` disagrees with it, so a late change would hide the whole
 * dictionary and 400 every SDK in the wild.
 *
 * POST /translate still overwrites `supported_languages` with the list the SDK sends, so a
 * choice made here lasts until the next translation the client asks for.
 */
router.put(
  '/languages',
  withBearerToken,
  passport.authenticate('user', { session: false, failWithError: true }),
  catchErrors(
    async (
      req: RequestWithUserAndApiKey,
      res: express.Response<ProjectLanguagesResponse>,
      next: express.NextFunction,
    ) => {
      const { apiKeyInfos } = req;
      const dialect = wireDialect(req);
      const reject = async (status: number, error: string) => {
        res.status(status).send({
          ok: false,
          error,
          data: await projectLanguages(apiKeyInfos, dialect),
          message: '',
        });
      };

      if (!(await memberOf(apiKeyInfos.key, req.user?.email!))) {
        await reject(400, 'Project not found');
        return;
      }

      const parsed = putLanguagesZodSchema.safeParse(req.body);
      if (!parsed.success) {
        await reject(400, 'Invalid request body');
        return;
      }

      const result = await setProjectLanguages({
        apiKeyInfos,
        languages: parsed.data.languages,
        primaryLanguage: parsed.data.primaryLanguage,
      });
      if (!result.ok) {
        await reject(400, result.error);
        return;
      }
      const updated = result.project;

      res.status(200).send({
        ok: true,
        data: await projectLanguages(updated, dialect),
        error: '',
        message: '',
      });
      return;
    },
  ),
);

router.delete(
  '/translations/:id',
  withBearerToken,
  passport.authenticate('user', { session: false, failWithError: true }),
  catchErrors(async (req: RequestWithUserAndApiKey, res: express.Response, next: express.NextFunction) => {
    const { apiKeyInfos } = req;
    const userProject = await prisma.userProjects.findFirst({
      where: {
        email: req.user?.email!,
        TranslationsApiKeys: {
          key: apiKeyInfos.key,
          activated_at: {
            not: null,
          },
        },
      },
    });
    if (!userProject) {
      res.status(400).send({
        ok: false,
        error: 'Project not found',
        data: {
          primaryLanguage: apiKeyInfos.primary_language as Lang,
          translations: [],
          supportedLanguages: toWireLangs(splitLangList(apiKeyInfos.supported_languages), wireDialect(req)),
          apiKeyInfos,
        },
        message: '',
      });
      return;
    }

    const { id } = req.params as { id: string };

    await deleteTranslation({ apiKey: apiKeyInfos.key, id: Number(id) });
    res.status(200).send({ ok: true, data: {}, error: '', message: '' });
  }),
);

router.get(
  '/users',
  withBearerToken,
  passport.authenticate('user', { session: false, failWithError: true }),
  catchErrors(async (req: RequestWithUserAndApiKey, res: express.Response, next: express.NextFunction) => {
    const { apiKeyInfos } = req;
    const userProject = await prisma.userProjects.findFirst({
      where: {
        email: req.user?.email!,
        TranslationsApiKeys: {
          key: apiKeyInfos.key,
          activated_at: {
            not: null,
          },
        },
      },
    });
    if (!userProject && !req.user?.is_admin) {
      res.status(400).send({ ok: false, error: 'Project not found', data: {}, message: '' });
      return;
    }
    const users = await prisma.userProjects.findMany({
      where: {
        translations_api_key: apiKeyInfos.key,
      },
      include: {
        User: true,
      },
    });
    res.status(200).send({ ok: true, data: { users }, error: '', message: '' });
  }),
);

router.post(
  '/add-user-to-project',
  withBearerToken,
  passport.authenticate('user', { session: false, failWithError: true }),
  catchErrors(async (req: RequestWithUserAndApiKey, res: express.Response, next: express.NextFunction) => {
    const { apiKeyInfos } = req;
    if (!canManageProject(apiKeyInfos, req.user)) {
      res.status(400).send({ ok: false, error: 'Unauthorized', data: {}, message: '' });
      return;
    }
    const { email } = req.body as { email: string };
    const result = await addUserToProject({ apiKeyInfos, email });
    if (!result.ok) {
      res.status(400).send({ ok: false, error: result.error, data: {}, message: '' });
      return;
    }
    // No email leaves this instance: the caller shows the invitation, or sends it itself.
    res.status(200).send({ ok: true, data: { invitation: result.invitation }, error: '', message: '' });
  }),
);

router.post(
  '/remove-user-from-project',
  withBearerToken,
  passport.authenticate('user', { session: false, failWithError: true }),
  catchErrors(async (req: RequestWithUserAndApiKey, res: express.Response, next: express.NextFunction) => {
    const { apiKeyInfos } = req;
    if (!canManageProject(apiKeyInfos, req.user)) {
      res.status(400).send({ ok: false, error: 'Unauthorized', data: {}, message: '' });
      return;
    }
    const { email } = req.body as { email: string };
    const result = await removeUserFromProject({ apiKeyInfos, email });
    if (!result.ok) {
      res.status(400).send({ ok: false, error: result.error, data: {}, message: '' });
      return;
    }

    res.status(200).send({ ok: true, data: {}, error: '', message: '' });
  }),
);

export default router;
