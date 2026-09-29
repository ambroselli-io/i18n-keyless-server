import express from 'express';
import passport from 'passport';
import { z } from 'zod';
import prisma from '~/prisma';
import { catchErrors } from '../middlewares/errors.ts';
import type { RequestWithUser } from '~/types/request';
import { countryOf, statusOf, verifyUpdatesToken } from '~/service/self-hosted-registry';

/**
 * The receiver of the self-hosted instances' pings, on the maintainer's instance (every
 * image has it; only ours is called). The sender is `service/telemetry.ts`.
 *
 * `SelfHostedPing` is an event log: a boot, a subscription change, a confirmation, an
 * unsubscription each add a row, and the latest row of an install is its state.
 */
const router = express.Router();

// Too long is cut, not refused: an old instance must never lose its ping over a field.
const cut = (max: number) =>
  z
    .string()
    .trim()
    .transform((value) => value.slice(0, max))
    .nullish();

const pingSchema = z.object({
  install_id: z
    .string()
    .trim()
    .min(1)
    .transform((value) => value.slice(0, 64)),
  version: cut(32),
  // A malformed address is dropped, not refused, for the same reason.
  email: z.string().trim().toLowerCase().max(254).email().nullish().catch(null),
  install_method: cut(16),
  database: cut(16),
  ai_provider: cut(32),
  arch: cut(16),
  node_version: cut(16),
});

router.post(
  '/ping',
  catchErrors(async (req: express.Request, res: express.Response) => {
    const parsed = pingSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'install_id required' });
      return;
    }
    const ping = parsed.data;
    const previous = await prisma.selfHostedPing.findFirst({
      where: { install_id: ping.install_id },
      orderBy: { created_at: 'desc' },
    });
    const email = ping.email || null;
    // The confirmation belongs to an address: it carries over while the address stays, and
    // is lost when it changes or after an unsubscription (the previous row has no email).
    const email_confirmed_at =
      email && previous?.email === email ? previous.email_confirmed_at ?? null : null;
    const row = await prisma.selfHostedPing.create({
      data: {
        install_id: ping.install_id,
        version: ping.version || 'unknown',
        email,
        email_confirmed_at,
        install_method: ping.install_method ?? null,
        database: ping.database ?? null,
        ai_provider: ping.ai_provider ?? null,
        arch: ping.arch ?? null,
        node_version: ping.node_version ?? null,
        country: await countryOf(req.ip),
      },
    });
    res.status(200).json({ ok: true, data: { subscription: statusOf(row) } });
  }),
);

/** What the instance's settings page shows: none, pending (link not clicked yet), confirmed. */
router.get(
  '/subscription',
  catchErrors(async (req: express.Request, res: express.Response) => {
    const install_id = typeof req.query.install_id === 'string' ? req.query.install_id : '';
    if (!install_id) {
      res.status(400).json({ ok: false, error: 'install_id required' });
      return;
    }
    const latest = await prisma.selfHostedPing.findFirst({
      where: { install_id },
      orderBy: { created_at: 'desc' },
    });
    res.status(200).json({ ok: true, data: { subscription: latest ? statusOf(latest) : 'none' } });
  }),
);

function page(res: express.Response, status: number, title: string, text: string) {
  res
    .status(status)
    .type('html')
    .send(
      `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5"><h1>${title}</h1><p>${text}</p></body>`,
    );
}

/** A copy of the install's latest row, with the email state changed: the new event. */
async function recordEmailEvent(
  install_id: string,
  change: { email: string | null; email_confirmed_at: Date | null },
) {
  const latest = await prisma.selfHostedPing.findFirst({
    where: { install_id },
    orderBy: { created_at: 'desc' },
  });
  await prisma.selfHostedPing.create({
    data: {
      install_id,
      version: latest?.version ?? 'unknown',
      install_method: latest?.install_method ?? null,
      database: latest?.database ?? null,
      ai_provider: latest?.ai_provider ?? null,
      arch: latest?.arch ?? null,
      node_version: latest?.node_version ?? null,
      country: latest?.country ?? null,
      ...change,
    },
  });
}

/** The link in the confirmation email (the shop signs it): the double opt-in's second step. */
router.get(
  '/confirm',
  catchErrors(async (req: express.Request, res: express.Response) => {
    const token = verifyUpdatesToken(req.query.token, 'confirm');
    if (!token.ok)
      return page(
        res,
        400,
        'This link does not work',
        `${token.error}. Subscribe again from your instance's settings.`,
      );
    const { email, install_id } = token.payload;
    await recordEmailEvent(install_id, { email, email_confirmed_at: new Date() });
    page(
      res,
      200,
      'Subscribed',
      `${email} will get the important i18n-keyless updates: security fixes and bug fixes. Every email has a link to unsubscribe.`,
    );
  }),
);

/** The link in every update email. POST too, for one-click unsubscribe (RFC 8058). */
const unsubscribe = catchErrors(async (req: express.Request, res: express.Response) => {
  const token = verifyUpdatesToken(req.query.token, 'unsubscribe');
  if (!token.ok) return page(res, 400, 'This link does not work', `${token.error}.`);
  const { email, install_id } = token.payload;
  const latest = await prisma.selfHostedPing.findFirst({
    where: { install_id },
    orderBy: { created_at: 'desc' },
  });
  if (latest?.email === email) await recordEmailEvent(install_id, { email: null, email_confirmed_at: null });
  page(res, 200, 'Unsubscribed', `${email} will get no more i18n-keyless update emails.`);
});
router.get('/unsubscribe', unsubscribe);
router.post('/unsubscribe', unsubscribe);

/**
 * The confirmed addresses, one per address: what the shop's `updates:send` script mails.
 * Admins only — on our instance, the shop's admin user.
 */
router.get(
  '/subscribers',
  passport.authenticate('user', { session: false, failWithError: true }),
  catchErrors(async (req: RequestWithUser, res: express.Response) => {
    if (!req.user?.is_admin) {
      res.status(403).json({ ok: false, error: 'Admins only' });
      return;
    }
    const rows = await prisma.selfHostedPing.findMany({
      orderBy: { created_at: 'desc' },
      select: { install_id: true, email: true, email_confirmed_at: true },
    });
    const seenInstalls = new Set<string>();
    const subscribers = new Map<string, string>();
    for (const row of rows) {
      if (seenInstalls.has(row.install_id)) continue; // only the latest row of an install counts
      seenInstalls.add(row.install_id);
      if (row.email && row.email_confirmed_at && !subscribers.has(row.email)) {
        subscribers.set(row.email, row.install_id);
      }
    }
    res.status(200).json({
      ok: true,
      data: { subscribers: [...subscribers].map(([email, install_id]) => ({ email, install_id })) },
    });
  }),
);

export default router;
