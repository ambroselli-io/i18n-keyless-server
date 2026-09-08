import type { TranslationsApiKeys, User } from '@prisma/client';
import prisma from '~/prisma';
import { ensureUser, invitationFor, type Invitation } from '~/service/project-creation';
import {
  langColumn,
  splitLangList,
  toV3,
  toV3OrUndefined,
  toWire,
  type Dialect,
  type LangColumn,
  type V3Lang,
  type WireLang,
} from '~/utils/langs';
import { toWireLangs, withReviewed } from '~/utils/translation-row';

/**
 * What a signed-in human can do to a project from the dashboard, as plain functions.
 *
 * `controllers/project.ts` and the MCP tools both call these, so an agent holding a token
 * for a project can do exactly what its owner can on i18n-keyless.com — no more, no less.
 * The HTTP layer keeps its own parsing and response shapes; the decisions live here.
 */

/** The project's own row, or null when the user is not a member of it. */
export function memberOf(apiKey: string, email: string) {
  return prisma.userProjects.findFirst({
    where: {
      email,
      TranslationsApiKeys: {
        key: apiKey,
        activated_at: {
          not: null,
        },
      },
    },
  });
}

export async function projectLanguages(apiKeyInfos: TranslationsApiKeys, dialect: Dialect) {
  const storedPrimary = toV3OrUndefined(apiKeyInfos.primary_language);
  const translationsCount = await prisma.translations.count({ where: { api_key: apiKeyInfos.key } });
  return {
    primaryLanguage: storedPrimary ? toWire(storedPrimary, dialect) : null,
    supportedLanguages: toWireLangs(splitLangList(apiKeyInfos.supported_languages), dialect),
    canChangePrimary: translationsCount === 0,
  };
}

/**
 * One cell of one row, plus the stamp every client caches its dictionary against, so the
 * fix reaches devices at their next refresh.
 *
 * A row is addressed by (id, api_key) alone. v2 also branched on the project's primary
 * language, because that chose the table — and silently did nothing when it was neither
 * fr nor en. There is one table now, so the branch is gone with it.
 *
 * A value a person typed is a value a person reviewed: the language joins
 * `reviewed_languages` in the same write, so the review flow does not ask twice.
 */
export async function overrideTranslation({
  apiKey,
  id,
  language,
  value,
}: {
  apiKey: string;
  id: number;
  language: WireLang;
  value: string;
}) {
  const lang = toV3(language);
  const current = await prisma.translations.findFirst({
    where: { id, api_key: apiKey },
    select: { reviewed_languages: true },
  });
  const row = await prisma.translations.update({
    where: { id, api_key: apiKey },
    data: {
      [langColumn(lang)]: value,
      reviewed_languages: withReviewed(current?.reviewed_languages, [lang], true),
    } as Partial<Record<LangColumn, string>> & { reviewed_languages: string },
  });
  await prisma.translationsApiKeys.update({
    where: { key: apiKey },
    data: { last_translation_updated_at: `${Date.now()}` },
  });
  return row;
}

/**
 * Mark the cells of one row as reviewed by a human, or take the mark back. No cache stamp:
 * the review changes nothing a client renders.
 */
export async function setTranslationsReviewed({
  apiKey,
  id,
  languages,
  reviewed,
}: {
  apiKey: string;
  id: number;
  languages: readonly WireLang[];
  reviewed: boolean;
}) {
  const current = await prisma.translations.findFirst({ where: { id, api_key: apiKey } });
  if (!current) return null;
  return prisma.translations.update({
    where: { id, api_key: apiKey },
    data: { reviewed_languages: withReviewed(current.reviewed_languages, languages.map(toV3), reviewed) },
  });
}

export async function deleteTranslation({ apiKey, id }: { apiKey: string; id: number }) {
  return prisma.translations.delete({
    where: { id, api_key: apiKey },
  });
}

export type SetLanguagesResult = { ok: true; project: TranslationsApiKeys } | { ok: false; error: string };

/**
 * Set the project's languages.
 *
 * The primary language is only settable while the project holds no translation. After that
 * it is frozen: it is the `source_lang` of every row, and POST /translate rejects a client
 * whose `primaryLanguage` disagrees with it, so a late change would hide the whole
 * dictionary and 400 every SDK in the wild.
 *
 * POST /translate still overwrites `supported_languages` with the list the SDK sends, so a
 * choice made here lasts until the next translation the client asks for.
 */
export async function setProjectLanguages({
  apiKeyInfos,
  languages,
  primaryLanguage,
}: {
  apiKeyInfos: TranslationsApiKeys;
  languages: WireLang[];
  primaryLanguage?: WireLang;
}): Promise<SetLanguagesResult> {
  const storedPrimary = toV3OrUndefined(apiKeyInfos.primary_language);
  const wantedPrimary = primaryLanguage ? toV3(primaryLanguage) : undefined;
  const changesPrimary = !!wantedPrimary && wantedPrimary !== storedPrimary;
  if (changesPrimary) {
    const translationsCount = await prisma.translations.count({ where: { api_key: apiKeyInfos.key } });
    if (translationsCount > 0) {
      return {
        ok: false,
        error: 'The primary language cannot be changed once the project has translations.',
      };
    }
  }

  // Canonicalise to v3 before storing, and drop duplicates: a v2 client can send `cn`
  // and `zh-Hans` in the same array, and they are one column.
  const canonical: V3Lang[] = [];
  for (const lang of languages) {
    const v3 = toV3(lang);
    if (!canonical.includes(v3)) canonical.push(v3);
  }

  const project = await prisma.translationsApiKeys.update({
    where: { key: apiKeyInfos.key },
    data: {
      supported_languages: canonical.join(','),
      ...(changesPrimary ? { primary_language: wantedPrimary } : {}),
      // Clients cache the dictionary against this stamp — a shorter list must reach
      // them as promptly as a new translation does.
      last_translation_updated_at: `${Date.now()}`,
    },
  });
  return { ok: true, project };
}

export type MemberResult = { ok: true; invitation: Invitation | null } | { ok: false; error: string };

/** The owner — the email on the api key row — manages the team, like the dashboard. */
export function isProjectOwner(apiKeyInfos: TranslationsApiKeys, email: string | undefined) {
  return !!email && email === apiKeyInfos.email;
}

/** Owners manage their project; instance admins manage every project. */
export function canManageProject(apiKeyInfos: TranslationsApiKeys, user: User | undefined) {
  return !!user && (user.is_admin || isProjectOwner(apiKeyInfos, user.email));
}

export async function addUserToProject({
  apiKeyInfos,
  email,
}: {
  apiKeyInfos: TranslationsApiKeys;
  email: string;
}): Promise<MemberResult> {
  const newProjectUser = await ensureUser(email);
  const already = await prisma.userProjects.findFirst({
    where: { email: newProjectUser.email, translations_api_key: apiKeyInfos.key },
  });
  if (!already) {
    await prisma.userProjects.create({
      data: {
        email: newProjectUser.email,
        translations_api_key: apiKeyInfos.key,
      },
    });
  }
  // The product sends no email: the caller shows the invitation, or sends it itself.
  return { ok: true, invitation: await invitationFor(newProjectUser, apiKeyInfos) };
}

export async function removeUserFromProject({
  apiKeyInfos,
  email,
}: {
  apiKeyInfos: TranslationsApiKeys;
  email: string;
}): Promise<MemberResult> {
  const userProject = await prisma.userProjects.findFirst({
    where: {
      email,
      translations_api_key: apiKeyInfos.key,
    },
  });
  if (!userProject) {
    return { ok: false, error: 'User not found' };
  }
  await prisma.userProjects.delete({
    where: { id: userProject.id, translations_api_key: apiKeyInfos.key },
  });
  return { ok: true, invitation: null };
}
