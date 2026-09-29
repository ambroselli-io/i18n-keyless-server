import prisma from '~/prisma';

/**
 * The AI provider refusing this instance's calls: a wrong key, no credits left, a model
 * that does not exist. That is the operator's to fix, not a product bug — so it never goes
 * to the maintainer's Sentry (the default DSN on every instance). And it never goes to an
 * SDK either: the browser SDKs print what they receive in every visitor's console, and
 * even "this instance cannot translate" is not theirs to know. Only the instance's admins
 * see it, on the dashboard.
 *
 * No state of its own: the failed call's `LLMRequest` row is marked with this
 * `finishReason`, and the latest row decides — so it survives a restart, and the next call
 * that passes clears it.
 */
export const REFUSED_FINISH_REASON = 'refused';

export type ProviderRefusal = { message: string; at: string };

/** The rows that say something about the provider: a success, or a refusal. A 5xx or a timeout does not. */
export const RELEVANT_CALLS = { OR: [{ error: null }, { finishReason: REFUSED_FINISH_REASON }] };

/** The refusal the provider answered the latest call with, or null when that call was fine. */
export async function latestProviderRefusal(): Promise<ProviderRefusal | null> {
  const latest = await prisma.lLMRequest.findFirst({
    where: RELEVANT_CALLS,
    orderBy: { created_at: 'desc' },
    select: { error: true, finishReason: true, created_at: true },
  });
  if (!latest || latest.finishReason !== REFUSED_FINISH_REASON) return null;
  return { message: latest.error ?? '', at: latest.created_at.toISOString() };
}

// 401/403: the key. 402: payment. 404: the model name.
const OPERATOR_STATUS_CODES = new Set([401, 402, 403, 404]);
// A 429 is usually "later" (retried), but OpenAI and others also answer 429 for an empty
// balance ("insufficient_quota"), which no amount of waiting fixes.
const EXHAUSTED = /insufficient_quota|quota|credit|billing|balance/i;

/**
 * The provider's reason when `error` is a refusal the operator must fix, null for anything
 * else (a transient 5xx, a rate limit, a bug of ours). Walks the AI SDK's wrappers:
 * `RetryError.lastError` and `cause`.
 */
export function refusalReason(error: unknown, depth = 0): string | null {
  if (typeof error !== 'object' || error === null || depth > 3) return null;
  const { name, message, statusCode, responseBody } = error as {
    name?: string;
    message?: string;
    statusCode?: number;
    responseBody?: string;
  };
  if (name === 'AI_LoadAPIKeyError') return message ?? 'No API key';
  if (statusCode && OPERATOR_STATUS_CODES.has(statusCode)) return message ?? `HTTP ${statusCode}`;
  if (statusCode === 429 && EXHAUSTED.test(`${message ?? ''} ${responseBody ?? ''}`)) {
    return message ?? 'Quota exhausted';
  }
  const inner = error as { lastError?: unknown; cause?: unknown };
  return refusalReason(inner.lastError, depth + 1) ?? refusalReason(inner.cause, depth + 1);
}
