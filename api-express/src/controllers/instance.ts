import express from 'express';
import passport from 'passport';
import { z } from 'zod';
import { generateText } from 'ai';
import { catchErrors } from '~/middlewares/errors';
import prisma from '~/prisma';
import { DASHBOARD_SENTRY_KEY } from '~/config';
import type { RequestWithUser } from '~/types/request';
import type {
  AiCheckResponse,
  AlertCheckResponse,
  InstanceResponse,
  InstanceSettingsResponse,
} from '~/types/responses';
import {
  aiConfig,
  appUrl,
  describeSettings,
  ENV_NAMES,
  getSetting,
  learnAppUrl,
  licenseStatus,
  normalizeUrl,
  saveSettings,
  SETTING_KEYS,
  settingSource,
  type SettingKey,
} from '~/service/instance-settings';
import { verifyLicense } from '~/service/license';
import { sendAlert } from '~/service/alert-webhook';
import { requestConfirmation, sendPing } from '~/service/telemetry';
import { isAiProvider } from '~/utils/ai-providers';
import { translationModel } from '~/utils/ai-model';
import packageJson from '../../package.json';

const router: express.Router = express.Router();

/**
 * What the dashboard needs before anyone is signed in: whether this instance still has to
 * create its first account, whether it can translate, and how close it is to the free
 * edition's one project. Public, and carries nothing else — "unlicensed" is not a secret,
 * it is the banner.
 */
router.get(
  '/',
  catchErrors(async (_req: express.Request, res: express.Response<InstanceResponse>) => {
    const users = await prisma.user.count();
    const projects = await prisma.translationsApiKeys.count();
    res.status(200).send({
      ok: true,
      data: {
        needs_setup: users === 0,
        version: packageJson.version,
        // Where the dashboard reports its errors — the maintainer's, unless SENTRY_KEY=off.
        sentry_dsn: DASHBOARD_SENTRY_KEY || null,
        licensed: licenseStatus().ok,
        ai_configured: aiConfig().configured,
        project_count: projects,
        free_project_limit: Number.MAX_SAFE_INTEGER,
      },
      error: '',
      message: '',
    });
  }),
);

/** The settings are the instance's: its admins, nobody else. */
const adminOnly = [
  passport.authenticate('user', { session: false, failWithError: true }),
  (req: RequestWithUser, res: express.Response, next: express.NextFunction) => {
    if (req.user?.is_admin) return next();
    res.status(403).send({ ok: false, error: 'Admins only', data: null, message: '' });
  },
];

router.get(
  '/settings',
  ...adminOnly,
  catchErrors(async (req: RequestWithUser, res: express.Response<InstanceSettingsResponse>) => {
    res.status(200).send({ ok: true, data: await describeSettings(req), error: '', message: '' });
  }),
);

// A string sets, an empty string or null clears; an absent key is left alone.
const optionalSetting = z.string().max(4096).nullable().optional();
const settingsSchema = z
  .object({
    license_key: optionalSetting,
    ai_provider: optionalSetting,
    ai_model: optionalSetting,
    ai_api_key: optionalSetting,
    ai_base_url: optionalSetting,
    app_url: optionalSetting,
    alert_webhook_url: optionalSetting,
  })
  .strict();

/**
 * Save the settings. Every value is checked before anything is written — a licence must
 * verify, a provider must exist, a URL must be one — so a typo is a 400 with the reason,
 * not a broken instance. A key the environment owns is refused: the environment wins at
 * read time, so accepting it would save something that never applies.
 */
router.put(
  '/settings',
  ...adminOnly,
  catchErrors(async (req: RequestWithUser, res: express.Response<InstanceSettingsResponse>) => {
    const parsed = settingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).send({ ok: false, error: 'Invalid settings', data: null, message: '' });
      return;
    }
    const patch: Partial<Record<SettingKey, string | null>> = {};
    // `updates_email` is not in the schema: it changes through /updates, which confirms it.
    for (const key of Object.keys(parsed.data) as Array<keyof typeof parsed.data>) {
      patch[key] = parsed.data[key]?.trim() || null;
    }
    const fail = (error: string) => res.status(400).send({ ok: false, error, data: null, message: '' });

    for (const key of Object.keys(patch) as SettingKey[]) {
      if (settingSource(key) === 'env') {
        fail(`${key} is set by the environment (${ENV_NAMES[key].join(' or ')}); change it there.`);
        return;
      }
    }
    if (patch.license_key) {
      const verified = verifyLicense(patch.license_key);
      if (!verified.ok) {
        fail(
          `${verified.error}. The licence starts with "ik1." — copy it whole from the email or the purchase page.`,
        );
        return;
      }
    }
    if (patch.ai_provider && !isAiProvider(patch.ai_provider)) {
      fail(`Unknown AI provider "${patch.ai_provider}"`);
      return;
    }
    for (const key of ['app_url', 'ai_base_url', 'alert_webhook_url'] as const) {
      const value = patch[key];
      if (!value) continue;
      const url = normalizeUrl(value);
      if (!url) {
        fail(`${key} must be an http(s) URL`);
        return;
      }
      patch[key] = url;
    }

    saveSettings(patch);
    // The admin saved without a public URL: the one they are on is the right answer.
    learnAppUrl(req);
    res.status(200).send({ ok: true, data: await describeSettings(req), error: '', message: '' });
  }),
);

const aiCheckSchema = z
  .object({
    ai_provider: optionalSetting,
    ai_model: optionalSetting,
    ai_api_key: optionalSetting,
    ai_base_url: optionalSetting,
  })
  .strict();

/**
 * One tiny call to the provider with the settings as typed (falling back to the saved
 * ones), so an admin knows the key works before saving it. Nothing is stored.
 */
router.post(
  '/settings/ai-check',
  ...adminOnly,
  catchErrors(async (req: RequestWithUser, res: express.Response<AiCheckResponse>) => {
    const parsed = aiCheckSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).send({ ok: false, error: 'Invalid settings', data: null, message: '' });
      return;
    }
    const { ai_provider, ai_model, ai_api_key, ai_base_url } = parsed.data;
    if (ai_provider && !isAiProvider(ai_provider)) {
      res
        .status(400)
        .send({ ok: false, error: `Unknown AI provider "${ai_provider}"`, data: null, message: '' });
      return;
    }
    try {
      const result = await generateText({
        model: translationModel({
          provider: ai_provider || undefined,
          model: ai_model || undefined,
          apiKey: ai_api_key || undefined,
          baseURL: ai_base_url || undefined,
        }),
        prompt: 'Translate "Hello" to French. Answer with the translation only.',
        maxTokens: 20,
      });
      res.status(200).send({
        ok: true,
        data: { model_id: result.response.modelId, reply: result.text.trim() },
        error: '',
        message: '',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      res.status(400).send({ ok: false, error: `The provider refused: ${message}`, data: null, message: '' });
    }
  }),
);

/**
 * One test message to the webhook as typed (or the saved one), so an admin sees it arrive
 * before saving it.
 */
router.post(
  '/settings/alert-check',
  ...adminOnly,
  catchErrors(async (req: RequestWithUser, res: express.Response<AlertCheckResponse>) => {
    const parsed = z
      .object({ alert_webhook_url: optionalSetting })
      .strict()
      .safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).send({ ok: false, error: 'Invalid settings', data: null, message: '' });
      return;
    }
    const typed = parsed.data.alert_webhook_url?.trim();
    const url = typed ? normalizeUrl(typed) : getSetting('alert_webhook_url');
    if (!url) {
      res.status(400).send({
        ok: false,
        error: typed ? 'alert_webhook_url must be an http(s) URL' : 'No webhook URL',
        data: null,
        message: '',
      });
      return;
    }
    const result = await sendAlert(
      `i18n-keyless (${appUrl()}): a test alert. You will get a message here when your AI provider refuses the translations.`,
      url,
    );
    if (!result.ok) {
      res.status(400).send({ ok: false, error: result.error, data: null, message: '' });
      return;
    }
    res.status(200).send({ ok: true, data: { sent: true }, error: '', message: '' });
  }),
);

/**
 * Product-update emails: the admin gives an address, the shop mails a confirmation link
 * (double opt-in), and the address rides on every ping from then on. The product sends no
 * email itself; `service/telemetry.ts` holds the whole exchange.
 */
router.post(
  '/updates',
  ...adminOnly,
  catchErrors(async (req: RequestWithUser, res: express.Response<InstanceSettingsResponse>) => {
    const parsed = z.object({ email: z.string().trim().toLowerCase().email().max(254) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).send({ ok: false, error: 'A valid email address, please', data: null, message: '' });
      return;
    }
    const sent = await requestConfirmation(parsed.data.email);
    if (!sent.ok) {
      res.status(502).send({
        ok: false,
        error: `The confirmation email could not be sent: ${sent.error}`,
        data: null,
        message: '',
      });
      return;
    }
    saveSettings({ updates_email: parsed.data.email });
    await sendPing();
    res.status(200).send({ ok: true, data: await describeSettings(req), error: '', message: '' });
  }),
);

router.delete(
  '/updates',
  ...adminOnly,
  catchErrors(async (req: RequestWithUser, res: express.Response<InstanceSettingsResponse>) => {
    saveSettings({ updates_email: null });
    await sendPing();
    res.status(200).send({ ok: true, data: await describeSettings(req), error: '', message: '' });
  }),
);

export default router;
