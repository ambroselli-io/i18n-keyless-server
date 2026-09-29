import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type express from 'express';
import { ENVIRONMENT, PORT } from '~/config';
import { verifyLicense } from '~/service/license';
import { latestProviderRefusal } from '~/service/ai-status';
// A cycle (telemetry reads the settings), safe: each side only calls the other at run time.
import { subscriptionStatus } from '~/service/telemetry';
import { AI_PROVIDERS, DEFAULT_MODELS, isAiProvider, type AiProvider } from '~/utils/ai-providers';
import type { InstanceSettingsView, SettingSource } from '~/types/instance';

/**
 * The settings of this instance: the licence, the AI provider, the public URL.
 *
 * Two places can hold them, and the environment always wins:
 *
 * 1. **The environment** — a `.env` next to docker-compose, ONCE's "Environment" form, the
 *    vendor's own deploy. Set there, a value is read-only in the dashboard.
 * 2. **`settings.json` in the data directory** (`/storage` in the container, next to the
 *    SQLite file, inside the backup) — what an admin saves from the dashboard's settings
 *    screen. This is how a ONCE install gets its licence: ONCE asks for a host name and
 *    nothing else, boots the image, and only an app that is *up* can be configured. So the
 *    instance boots with no licence, and the first admin pastes it in the browser.
 *
 * Everything is read at call time, never at import time: a save takes effect on the next
 * request, with no restart.
 */
export const SETTING_KEYS = [
  'license_key',
  'ai_provider',
  'ai_model',
  'ai_api_key',
  'ai_base_url',
  'app_url',
  'alert_webhook_url',
  'updates_email',
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];
export type InstanceSettings = Partial<Record<SettingKey, string>>;

/** The environment variables each setting answers to; the first one set wins. */
export const ENV_NAMES: Record<SettingKey, readonly string[]> = {
  license_key: ['LICENSE_KEY'],
  ai_provider: ['AI_PROVIDER'],
  ai_model: ['AI_MODEL'],
  ai_api_key: ['AI_API_KEY', 'MISTRAL_API_KEY'],
  ai_base_url: ['AI_BASE_URL'],
  app_url: ['APP_URL', 'API_URL'],
  alert_webhook_url: ['ALERT_WEBHOOK_URL'],
  // Dashboard only: a subscription is confirmed by a link, not declared in a file.
  updates_email: [],
};

/**
 * Where the instance keeps what must survive a restart: `/storage` (ONCE's convention, the
 * volume of docker-compose), or `DATA_DIR`, or `.data/` next to the source in development.
 */
export function dataDir(): string {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  if (existsSync('/storage')) return '/storage';
  return resolve(process.cwd(), '.data');
}

export function settingsPath(): string {
  return resolve(dataDir(), 'settings.json');
}

let cache: { path: string; values: InstanceSettings } | null = null;

/** Forget the file contents; the next read goes back to disk. For the tests. */
export function resetSettingsCache() {
  cache = null;
}

function fromEnv(key: SettingKey): string | undefined {
  for (const name of ENV_NAMES[key]) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

function fromFile(): InstanceSettings {
  const path = settingsPath();
  if (cache && cache.path === path) return cache.values;
  const values: InstanceSettings = {};
  if (existsSync(path)) {
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
      for (const key of SETTING_KEYS) {
        const value = parsed?.[key];
        if (typeof value === 'string' && value.trim()) values[key] = value.trim();
      }
    } catch (error) {
      // A corrupt file must not take the instance down: it boots unconfigured and says so.
      console.error(`i18n-keyless: cannot read ${path}, ignoring it:`, error);
    }
  }
  cache = { path, values };
  return values;
}

export function settingSource(key: SettingKey): SettingSource {
  if (fromEnv(key)) return 'env';
  if (fromFile()[key]) return 'file';
  return 'none';
}

export function getSetting(key: SettingKey): string | undefined {
  return fromEnv(key) ?? fromFile()[key];
}

export function getSettings(): InstanceSettings {
  const settings: InstanceSettings = {};
  for (const key of SETTING_KEYS) {
    const value = getSetting(key);
    if (value) settings[key] = value;
  }
  return settings;
}

/**
 * Writes `patch` into the file. An empty or null value removes the key. The caller has
 * validated the values and refused the keys the environment owns; this only persists.
 * Written whole and renamed into place, so a crash mid-write leaves the old file intact.
 */
export function saveSettings(patch: Partial<Record<SettingKey, string | null>>): InstanceSettings {
  const next: InstanceSettings = { ...fromFile() };
  for (const key of SETTING_KEYS) {
    if (!(key in patch)) continue;
    const value = patch[key]?.trim();
    if (value) next[key] = value;
    else delete next[key];
  }
  const path = settingsPath();
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  // Holds the AI key: the operator's eyes only.
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
  cache = { path, values: next };
  return next;
}

/** The licence, from wherever it is, verified. */
export function licenseStatus() {
  return verifyLicense(getSetting('license_key'));
}

export function aiConfig(): {
  provider: AiProvider;
  model: string;
  apiKey: string | undefined;
  baseURL: string | undefined;
  configured: boolean;
} {
  const raw = getSetting('ai_provider');
  const provider: AiProvider = isAiProvider(raw) ? raw : 'mistral';
  const apiKey = getSetting('ai_api_key');
  return {
    provider,
    model: getSetting('ai_model') || DEFAULT_MODELS[provider],
    apiKey,
    baseURL: getSetting('ai_base_url'),
    // A local OpenAI-compatible server (Ollama) takes no key.
    configured: !!apiKey || provider === 'openai-compatible',
  };
}

/**
 * The public origin of this instance, no trailing slash: what the cookie's `secure` flag,
 * the invitation links and the OAuth issuer are built from. Unset, the localhost fallback
 * keeps a bare `npm run dev` working; a real install learns it from the first admin's
 * sign-up (`requestOrigin`) or is told in the settings.
 */
export function appUrl(): string {
  return (getSetting('app_url') ?? `http://localhost:${PORT}`).replace(/\/+$/, '');
}

/**
 * The origin the browser reached the API on. `trust proxy` is on, so behind ONCE or nginx
 * `req.protocol` is the scheme the visitor used, not the one between the proxy and us.
 */
export function requestOrigin(req: express.Request): string | null {
  const host = req.get('host');
  if (!host) return null;
  return `${req.protocol}://${host}`;
}

/**
 * Learns `app_url` from the request when nothing configured it: called when the first admin
 * signs up and whenever an admin saves the settings without one. Never overrides.
 */
export function learnAppUrl(req: express.Request): void {
  if (getSetting('app_url')) return;
  const origin = requestOrigin(req);
  if (origin) saveSettings({ app_url: origin });
}

/** Enough of a secret to recognise it, not enough to use it. */
export function preview(secret: string | undefined): string | null {
  if (!secret) return null;
  if (secret.length <= 8) return '••••';
  return `${secret.slice(0, 4)}…${secret.slice(-4)}`;
}

/**
 * A URL an operator typed, normalised: `http(s)`, no trailing slash. Null when it is not
 * a URL at all.
 */
export function normalizeUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** The settings, as the dashboard shows them. `req` supplies the suggested public URL. */
export async function describeSettings(req?: express.Request): Promise<InstanceSettingsView> {
  const license = licenseStatus();
  const ai = aiConfig();
  const appUrlValue = getSetting('app_url') ?? null;
  return {
    license: license.ok
      ? {
          status: 'ok',
          error: null,
          email: license.license.email,
          id: license.license.id,
          preview: preview(getSetting('license_key')),
          source: settingSource('license_key'),
        }
      : {
          status: license.error === 'No licence key' ? 'missing' : 'invalid',
          error: license.error,
          email: null,
          id: null,
          preview: preview(getSetting('license_key')),
          source: settingSource('license_key'),
        },
    ai: {
      provider: ai.provider,
      model: ai.model,
      default_model: DEFAULT_MODELS[ai.provider],
      providers: AI_PROVIDERS,
      default_models: DEFAULT_MODELS,
      key_preview: preview(ai.apiKey),
      base_url: ai.baseURL ?? null,
      configured: ai.configured,
      refusal: await latestProviderRefusal(),
      sources: {
        provider: settingSource('ai_provider'),
        model: settingSource('ai_model'),
        api_key: settingSource('ai_api_key'),
        base_url: settingSource('ai_base_url'),
      },
    },
    app_url: {
      value: appUrlValue,
      effective: appUrl(),
      suggested: req ? requestOrigin(req) : null,
      source: settingSource('app_url'),
    },
    alerts: {
      webhook_preview: previewUrl(getSetting('alert_webhook_url')),
      source: settingSource('alert_webhook_url'),
    },
    updates: await describeUpdates(),
  };
}

/** The product-update subscription: the address kept here, and what the maintainer's side says of it. */
async function describeUpdates(): Promise<InstanceSettingsView['updates']> {
  const email = getSetting('updates_email') ?? null;
  if (!email) return { email: null, status: 'none' };
  return { email, status: (await subscriptionStatus()) ?? 'unknown' };
}

/** A webhook URL is a secret (Slack's, ntfy's topic): the host and the last characters only. */
export function previewUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return `${new URL(value).host}/…${value.slice(-4)}`;
  } catch {
    return preview(value);
  }
}

/**
 * The boot log. Nothing here stops the process, and nothing here is closed: an unlicensed
 * instance boots, answers `/up`, serves the dashboard and translates. The licence buys the
 * second project and nothing else (`service/project-creation.ts`).
 */
export function announceSettings(): void {
  if (ENVIRONMENT === 'test') return;
  const license = licenseStatus();
  if (license.ok) {
    console.log(`i18n-keyless: licensed to ${license.license.email} (${license.license.id})`);
  } else {
    console.log(
      [
        `i18n-keyless: no licence key (${license.error.toLowerCase()}). The product is fully free.`,
        `Donate to support the project and silence this prompt: paste the licence at ${appUrl()}/settings (or set LICENSE_KEY).`,
        'It starts with "ik1." and comes from https://i18n-keyless.com/self-hosted.',
      ].join('\n'),
    );
  }
  const ai = aiConfig();
  if (ai.configured) {
    console.log(`i18n-keyless: translating with ${ai.provider}/${ai.model}`);
  } else {
    console.warn(`i18n-keyless: no AI key. Add one at ${appUrl()}/settings (or set AI_API_KEY).`);
  }
  console.log(`i18n-keyless: settings in ${settingsPath()}; the environment overrides it.`);
}
