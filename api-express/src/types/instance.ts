import type { AiProvider } from '~/utils/ai-providers';

/**
 * Where a setting comes from. `env` is the operator's environment (a `.env`, ONCE's
 * Environment form): it wins, and the dashboard shows it read-only. `file` is what an admin
 * saved from the dashboard, kept in `/storage/settings.json`. `none` is unset.
 */
export type SettingSource = 'env' | 'file' | 'none';

/**
 * The instance settings as the dashboard sees them. Secrets never travel whole: the AI key
 * and the licence come back as a preview, enough to recognise which one is in place.
 */
export interface InstanceSettingsView {
  license: {
    status: 'ok' | 'missing' | 'invalid';
    error: string | null;
    /** Who the licence is bound to, when it verifies. */
    email: string | null;
    id: string | null;
    preview: string | null;
    source: SettingSource;
  };
  ai: {
    provider: AiProvider;
    /** The model in use: the operator's, or the provider's default. */
    model: string;
    default_model: string;
    providers: readonly AiProvider[];
    default_models: Record<AiProvider, string>;
    key_preview: string | null;
    base_url: string | null;
    /** A key is in place, or the provider needs none (a local Ollama). */
    configured: boolean;
    /**
     * The provider refused the last call (a wrong key, no credits): what it said, and when.
     * Admins only — never on a public route, never to an SDK.
     */
    refusal: { message: string; at: string } | null;
    sources: {
      provider: SettingSource;
      model: SettingSource;
      api_key: SettingSource;
      base_url: SettingSource;
    };
  };
  /** Where the instance POSTs when the AI provider starts refusing, and when it answers again. */
  alerts: {
    /** The host and the last characters: the URL itself is a secret. */
    webhook_preview: string | null;
    source: SettingSource;
  };
  /** Product-update emails (security and bug fixes), opt-in, confirmed by a link. */
  updates: {
    email: string | null;
    /** `unknown`: the maintainer's instance did not answer. */
    status: 'none' | 'pending' | 'confirmed' | 'unknown';
  };
  app_url: {
    /** What is configured, if anything. */
    value: string | null;
    /** What the API uses right now: `value`, or the localhost fallback. */
    effective: string;
    /** The origin the dashboard is being served on, as seen by the API: the natural value. */
    suggested: string | null;
    source: SettingSource;
  };
}
