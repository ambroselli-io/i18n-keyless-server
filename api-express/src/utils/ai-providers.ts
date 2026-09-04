/**
 * The providers the operator can choose from, and the model each one answers with when
 * `AI_MODEL` is not set. Pure data: `utils/ai-model.ts` builds the model, the settings
 * service validates a choice, the dashboard lists them — none of the three may import the
 * others for it.
 */
export const AI_PROVIDERS = ['mistral', 'openai', 'anthropic', 'google', 'openai-compatible'] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export function isAiProvider(value: unknown): value is AiProvider {
  return typeof value === 'string' && (AI_PROVIDERS as readonly string[]).includes(value);
}

export const DEFAULT_MODELS: Record<AiProvider, string> = {
  mistral: 'mistral-small-latest',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-haiku-4-5-20251001',
  google: 'gemini-2.0-flash',
  'openai-compatible': 'llama3.1',
};

/** The operator-facing name of each provider, for the settings screen. */
export const AI_PROVIDER_LABELS: Record<AiProvider, string> = {
  mistral: 'Mistral',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google',
  'openai-compatible': 'OpenAI-compatible (Ollama, Groq, Together, a proxy…)',
};
