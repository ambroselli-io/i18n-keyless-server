import prisma from '~/prisma';
import { appUrl, getSetting } from '~/service/instance-settings';
import { REFUSED_FINISH_REASON, RELEVANT_CALLS } from '~/service/ai-status';

/**
 * The operator's alert: one POST to a URL they paste in `/settings` (or `ALERT_WEBHOOK_URL`)
 * when the AI provider starts refusing the calls, and one when it works again. Not on every
 * call — on the change of state only.
 *
 * It costs the maintainer nothing and the operator nothing: the instance sends it, to
 * whatever the operator already uses — Slack, Discord, ntfy.sh (a free push to a phone),
 * n8n, Zapier. The product still sends no email.
 */

/** The body each receiver understands; anything unknown gets a JSON with the text in the usual keys. */
export function webhookRequest(url: string, text: string): { headers: Record<string, string>; body: string } {
  const host = new URL(url).hostname;
  const json = (body: object) => ({
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (host === 'hooks.slack.com') return json({ text });
  if (host === 'discord.com' || host === 'discordapp.com' || host.endsWith('.discord.com')) {
    return json({ content: text });
  }
  // ntfy shows a plain-text body as the notification, a JSON body as raw JSON.
  if (host === 'ntfy.sh' || host.startsWith('ntfy.')) {
    return { headers: { 'Content-Type': 'text/plain', Title: 'i18n-keyless', Tags: 'warning' }, body: text };
  }
  return json({ text, content: text, source: 'i18n-keyless', instance: appUrl() });
}

export async function sendAlert(
  text: string,
  url = getSetting('alert_webhook_url'),
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!url) return { ok: false, error: 'No webhook URL' };
  try {
    const { headers, body } = webhookRequest(url, text);
    const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return { ok: false, error: `The webhook answered HTTP ${res.status}` };
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Called after each LLMRequest row is written. Compares the two latest rows that say
 * something about the provider (a success, a refusal) and alerts when the state changed.
 * The DB read is awaited, the POST is not: a slow webhook never slows a translation.
 * Returns the POST, for the tests.
 */
export async function alertOnProviderChange(): Promise<Promise<unknown> | null> {
  if (!getSetting('alert_webhook_url')) return null;
  const [latest, previous] = await prisma.lLMRequest.findMany({
    where: RELEVANT_CALLS,
    orderBy: { created_at: 'desc' },
    take: 2,
    select: { error: true, finishReason: true },
  });
  if (!latest) return null;
  const refused = latest.finishReason === REFUSED_FINISH_REASON;
  const wasRefused = previous?.finishReason === REFUSED_FINISH_REASON;
  if (refused === wasRefused) return null;
  // The very first call of an instance succeeding is not news.
  if (!refused && !previous) return null;
  const text = refused
    ? [
        `i18n-keyless (${appUrl()}): your AI provider refused a translation. New texts stay untranslated until it is fixed.`,
        `The provider said: ${latest.error ?? 'nothing'}`,
        `Fix it: ${appUrl()}/settings`,
      ].join('\n')
    : `i18n-keyless (${appUrl()}): your AI provider answers again. Translations work.`;
  const sent = sendAlert(text).then((result) => {
    if (!result.ok) console.error('i18n-keyless: the alert webhook failed:', result.error);
    return result;
  });
  return sent;
}
