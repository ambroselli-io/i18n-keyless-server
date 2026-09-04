import type { LanguageModel } from 'ai';
import { createMistral } from '@ai-sdk/mistral';
import { createOpenAI } from '@ai-sdk/openai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { aiConfig } from '~/service/instance-settings';
import { DEFAULT_MODELS, isAiProvider, type AiProvider } from '~/utils/ai-providers';

export { AI_PROVIDERS, DEFAULT_MODELS, isAiProvider, type AiProvider } from '~/utils/ai-providers';

/**
 * The model that translates, chosen by the operator of the instance.
 *
 * The Vercel AI SDK speaks to every provider the same way, so the choice is four settings:
 * the provider, the model, the key, and a base URL for the OpenAI-compatible servers
 * (Ollama, Groq, Together, a proxy…). They come from the environment or from the
 * dashboard's settings screen (`service/instance-settings.ts`), read on every call so a
 * change applies at once. The default is Mistral, which is what i18n-keyless.com runs on.
 */
export function translationModel(
  overrides: {
    provider?: string;
    model?: string;
    apiKey?: string;
    baseURL?: string;
  } = {},
): LanguageModel {
  const current = aiConfig();
  const chosen: AiProvider = isAiProvider(overrides.provider) ? overrides.provider : current.provider;
  const id = overrides.model || (chosen === current.provider ? current.model : DEFAULT_MODELS[chosen]);
  const apiKey = overrides.apiKey ?? current.apiKey;
  const baseURL = overrides.baseURL ?? current.baseURL;
  switch (chosen) {
    case 'openai':
      return createOpenAI({ apiKey, baseURL })(id);
    case 'anthropic':
      return createAnthropic({ apiKey, baseURL })(id);
    case 'google':
      return createGoogleGenerativeAI({ apiKey, baseURL })(id);
    case 'openai-compatible':
      return createOpenAICompatible({
        name: 'openai-compatible',
        apiKey,
        baseURL: baseURL || 'http://localhost:11434/v1',
      })(id);
    case 'mistral':
    default:
      return createMistral({ apiKey, baseURL })(id);
  }
}

/** For logs and the `LLMRequest` rows: which model answered. */
export function translationModelId() {
  const { provider, model } = aiConfig();
  return `${provider}/${model}`;
}
