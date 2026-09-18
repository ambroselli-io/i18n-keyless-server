import type { TranslationsApiKeys, User } from '@prisma/client';
import { customAlphabet } from 'nanoid';
import prisma from '~/prisma';
import { appUrl } from '~/service/instance-settings';

const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz';
const nanoid = customAlphabet(alphabet, 16);

/**
 * Projects. Admins create them (the dashboard's "new project" form, the MCP
 * `create_project` tool, or a script such as the shop's), for themselves or for someone
 * else; a project is live the moment it exists. There is no billing here: the shop that
 * sells hosted plans is an admin user of its own instance.
 *
 * The product is fully available without a licence or a donation. A donation gets a licence
 * key that suppresses the donation prompt in the dashboard; it does not gate any feature.
 */

/** What to hand a person who has no password yet: the link that sets one. */
export interface Invitation {
  email: string;
  url: string;
  message: string;
}

export async function ensureUser(email: string): Promise<User> {
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) return existing;
  return prisma.user.create({ data: { email } });
}

/**
 * The invitation for `user`, or null when they already sign in with a password. The
 * product sends no email: the caller shows or sends the message itself.
 */
export async function invitationFor(user: User, project?: TranslationsApiKeys): Promise<Invitation | null> {
  const password = await prisma.password.findFirst({ where: { email: user.email } });
  if (password?.password?.trim()) return null;
  let token = user.new_user_token;
  if (!token) {
    token = nanoid();
    await prisma.user.update({ where: { email: user.email }, data: { new_user_token: token } });
  }
  const origin = appUrl();
  const url = `${origin}/login?token=${encodeURIComponent(token)}`;
  const message = [
    `You have access to ${project ? `the project "${project.app_name}"` : 'i18n-keyless'}.`,
    `Set your password and sign in here: ${url}`,
    ...(project ? [`Your translations: ${origin}/translations/${project.key}`] : []),
  ].join('\n');
  return { email: user.email, url, message };
}

export async function createProject({
  app_name,
  owner_email,
  billing_url = null,
}: {
  app_name: string;
  owner_email: string;
  /** Where this project's subscription is managed, when someone bills for it (the shop does). */
  billing_url?: string | null;
}): Promise<{ project: TranslationsApiKeys; invitation: Invitation | null }> {
  const owner = await ensureUser(owner_email);
  const project = await prisma.translationsApiKeys.create({
    data: {
      key: nanoid(),
      private_key: nanoid(),
      email: owner.email,
      app_name,
      billing_url,
      activated_at: new Date(),
    },
  });
  await prisma.userProjects.create({ data: { email: owner.email, translations_api_key: project.key } });
  return { project, invitation: await invitationFor(owner, project) };
}

/** Pause or resume a project: its key stops or starts answering. The rows stay. */
export function setProjectActive(project: TranslationsApiKeys, active: boolean) {
  return prisma.translationsApiKeys.update({
    where: { key: project.key },
    data: active
      ? { activated_at: project.activated_at ?? new Date(), deactivated_at: null }
      : { deactivated_at: new Date() },
  });
}
