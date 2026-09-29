import type { TranslationsApiKeys, User } from '@prisma/client';
import type { WireLang } from '~/utils/langs';
import type { WireTranslationRow } from '~/utils/translation-row';
import type { InstanceSettingsView } from '~/types/instance';

/** `GET /instance`: public, what the dashboard needs before anyone signs in. */
export interface InstanceResponse {
  ok: boolean;
  data: {
    needs_setup: boolean;
    version: string;
    sentry_dsn: string | null;
    licensed: boolean;
    ai_configured: boolean;
    /** How many projects this instance holds today. */
    project_count: number;
    /** No project limit: the product is fully free. */
    free_project_limit: number;
  };
  error: string;
  message: string;
}

/** `GET` / `PUT /instance/settings`: admins only. */
export interface InstanceSettingsResponse {
  ok: boolean;
  data: InstanceSettingsView | null;
  error: string;
  message: string;
}

/** `POST /instance/settings/ai-check`: what the provider answered. */
export interface AiCheckResponse {
  ok: boolean;
  data: { model_id: string; reply: string } | null;
  error: string;
  message: string;
}

/** `POST /instance/settings/alert-check`: the test alert went out. */
export interface AlertCheckResponse {
  ok: boolean;
  data: { sent: true } | null;
  error: string;
  message: string;
}

export interface UserConnexionResponse {
  ok: boolean;
  data: {
    user: User | null;
  };
  error: string;
  message: string;
}

export interface ProjectsResponse {
  ok: boolean;
  data: {
    projects: Array<TranslationsApiKeys>;
  };
  error: string;
  message: string;
}

export interface TranslationsResponse {
  ok: boolean;
  data: {
    // Any of the 48 languages can be the one a project is written in — v2 pinned this to
    // 'fr' | 'en' because the primary language chose the table. Spelled in the caller's
    // dialect, like every other code in the payload.
    primaryLanguage: WireLang;
    // Rows are flattened to one key per language code, in the dialect the caller speaks,
    // rather than exposing the `t_<lang>` storage columns. See `~/utils/translation-row`.
    translations: Array<WireTranslationRow>;
    // Also in the caller's dialect — a payload must never mix the two.
    supportedLanguages: Array<WireLang>;
    apiKeyInfos: TranslationsApiKeys;
  };
  error: string;
  message: string;
}

export interface TranslationResponse {
  ok: boolean;
  data: {
    translation: WireTranslationRow | null;
  };
  error: string;
  message: string;
}

export interface ProjectLanguagesResponse {
  ok: boolean;
  data: {
    // Null on a project no client has ever translated for: the primary language is only
    // set the first time something is written. The dashboard then has to ask for it.
    primaryLanguage: WireLang | null;
    // The stored list, re-spelled in the caller's dialect — same rule as every other
    // language code on the wire.
    supportedLanguages: Array<WireLang>;
    // False as soon as the project holds one translation. The primary language is the
    // `source_lang` of every row, so it is a choice that can only be made once.
    canChangePrimary: boolean;
  };
  error: string;
  message: string;
}
