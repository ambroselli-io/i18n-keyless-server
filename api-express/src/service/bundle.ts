import type { TranslationsApiKeys } from '@prisma/client';
import type { Translations } from 'i18n-keyless-core';
import { toV3OrUndefined, toWire, type Dialect, type V3Lang } from '~/utils/langs';
import {
  formatI18nDictForAllTranslations,
  languagesToEmitFor,
  listNamespaces,
  namespaceVersion,
  readDictionaryRows,
} from './dictionary.ts';

/**
 * The precompiled bundle: every namespace of a project, every enabled language, plus the
 * cursor a client passes back as `last_refresh` so its first fetch after boot is a delta,
 * not a download. Called by `GET /translate/bundle` and by the MCP `export_bundle` tool;
 * a build commits the files it yields (`bundleFiles`) next to the app.
 *
 * The cursor is the export time, in the units `GET /translate/:lang` already uses (epoch
 * ms as a string): the API answers a client carrying it with an empty payload until a row
 * of that namespace changes.
 */
export type TranslationBundle = {
  primaryLanguage: string;
  languages: string[];
  exportedAt: string;
  namespaces: Record<string, { lastRefresh: string; translations: Record<string, Translations> }>;
};

/** The manifest a client imports: the bundle without its dictionaries. */
export type BundleManifest = {
  primaryLanguage: string;
  languages: string[];
  exportedAt: string;
  namespaces: Record<string, { lastRefresh: string; languages: string[] }>;
};

export type ExportBundleResult =
  | { ok: true; bundle: TranslationBundle }
  | { ok: false; status: number; error: string };

export async function exportBundle(
  project: TranslationsApiKeys,
  dialect: Dialect,
  onlyNamespaces?: string[],
): Promise<ExportBundleResult> {
  if (!project.primary_language) {
    return { ok: false, status: 400, error: 'The project has no primary language yet' };
  }
  const primaryLanguage = toV3OrUndefined(project.primary_language);
  if (!primaryLanguage) {
    return { ok: false, status: 400, error: `Invalid primary language: ${project.primary_language}` };
  }
  const languagesToEmit = languagesToEmitFor(project, primaryLanguage);
  const namespaces = onlyNamespaces?.length ? onlyNamespaces : await listNamespaces(project.key);
  const exportedAt = `${Date.now()}`;
  const bundle: TranslationBundle = {
    primaryLanguage: toWire(primaryLanguage, dialect),
    languages: languagesToEmit.map((lang) => toWire(lang as V3Lang, dialect)),
    exportedAt,
    namespaces: {},
  };
  for (const namespace of namespaces) {
    const version = await namespaceVersion(project.key, namespace);
    const { rows, ugcRowsById } = await readDictionaryRows(project.key, namespace, languagesToEmit, version);
    bundle.namespaces[namespace] = {
      lastRefresh: exportedAt,
      translations: formatI18nDictForAllTranslations(rows, ugcRowsById, languagesToEmit, dialect),
    };
  }
  return { ok: true, bundle };
}

export function bundleManifest(bundle: TranslationBundle): BundleManifest {
  return {
    primaryLanguage: bundle.primaryLanguage,
    languages: bundle.languages,
    exportedAt: bundle.exportedAt,
    namespaces: Object.fromEntries(
      Object.entries(bundle.namespaces).map(([namespace, entry]) => [
        namespace,
        { lastRefresh: entry.lastRefresh, languages: Object.keys(entry.translations) },
      ]),
    ),
  };
}

/**
 * The files a build commits, relative to the bundle directory: `manifest.json` and one
 * `<namespace>/<lang>.json` per dictionary, so a bundler can code-split per language and an
 * app ships only the language it renders. The layout is the SDKs' `bundle.load(namespace,
 * lang)` contract: one file per (namespace, language), the manifest beside them.
 */
export function bundleFiles(bundle: TranslationBundle): Record<string, unknown> {
  const files: Record<string, unknown> = { 'manifest.json': bundleManifest(bundle) };
  for (const [namespace, entry] of Object.entries(bundle.namespaces)) {
    for (const [lang, translations] of Object.entries(entry.translations)) {
      files[`${namespace}/${lang}.json`] = translations;
    }
  }
  return files;
}
