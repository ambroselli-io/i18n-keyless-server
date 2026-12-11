import { describe, it, expect, vi, beforeEach } from 'vitest';

const generateObject = vi.hoisted(() => vi.fn());
vi.mock('ai', () => ({ generateObject }));
vi.mock('~/utils/ai-model', () => ({ translationModel: () => ({ modelId: 'mistral-small-latest' }) }));
const capture = vi.hoisted(() => vi.fn());
vi.mock('~/third-parties/sentry', () => ({ capture }));

import { translateWithAI } from '~/utils/aiTranslation';
import prisma from '~/prisma';
import { createApiKey } from './helpers/factories';
import { latestProviderRefusal, REFUSED_FINISH_REASON } from '~/service/ai-status';

/** Shapes a generateObject result the way the Vercel AI SDK does. */
const aiResult = (object: Record<string, unknown>) => ({
  object,
  response: { modelId: 'mistral-small-latest', id: 'resp-1', timestamp: new Date() },
  finishReason: 'stop',
  usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
  warnings: [],
});

beforeEach(() => {
  generateObject.mockReset();
  capture.mockReset();
});

describe('translateWithAI', () => {
  it('returns early, without calling the model, when every target is the source', async () => {
    const key = await createApiKey();
    const out = await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour',
      sourceLanguage: 'fr',
      targetLanguages: ['fr'],
    });

    expect(out).toEqual({});
    expect(generateObject).not.toHaveBeenCalled();
  });

  it('drops the source language from the targets it asks for', async () => {
    const key = await createApiKey();
    generateObject.mockResolvedValue(aiResult({ en: 'Hello' }));

    await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour',
      sourceLanguage: 'fr',
      targetLanguages: ['fr', 'en'],
    });

    const prompt = generateObject.mock.calls[0][0].prompt;
    expect(prompt).toContain('Translate from fr to: en.');
    expect(prompt).not.toContain('to: fr, en');
  });

  it('returns the model translations unchanged for ordinary codes', async () => {
    const key = await createApiKey();
    generateObject.mockResolvedValue(aiResult({ en: 'Hello', es: 'Hola' }));

    const out = await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour',
      sourceLanguage: 'fr',
      targetLanguages: ['en', 'es'],
    });

    expect(out).toEqual({ en: 'Hello', es: 'Hola' });
  });

  // v2 stored Chinese as `cn` and Czech as `cz`, so it pushed the model's own `cs`/`zh`
  // back onto those. v3 spells them the model's way, so the remap inverts: `cs` and `gr`
  // pass through, and only the v2 spellings are aliases now.
  it('keeps the ISO codes the model returns, which are the v3 schema codes', async () => {
    const key = await createApiKey();
    generateObject.mockResolvedValue(aiResult({ cs: 'Ahoj', 'zh-Hant': '你好', gr: 'Γεια' }));

    const out = await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour',
      sourceLanguage: 'fr',
      targetLanguages: ['cs', 'zh-Hant', 'el'],
    });

    expect(out).toEqual({ cs: 'Ahoj', 'zh-Hant': '你好', el: 'Γεια' });
    expect(out.cz).toBeUndefined();
    expect(out.cn).toBeUndefined();
  });

  // A bare `zh` says nothing about the script. It resolves to Simplified: that is what an
  // unqualified "Chinese" means, and what v2's `cn` column held.
  it('resolves a bare zh onto Simplified Chinese', async () => {
    const key = await createApiKey();
    generateObject.mockResolvedValue(aiResult({ zh: '你好' }));

    const out = await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour',
      sourceLanguage: 'fr',
      targetLanguages: ['zh-Hans'],
    });

    expect(out).toEqual({ 'zh-Hans': '你好' });
  });

  // A v2 spelling from the model would have named no column at all in v3.
  it('remaps the v2 spellings cn and cz onto their v3 codes', async () => {
    const key = await createApiKey();
    generateObject.mockResolvedValue(aiResult({ cn: '你好', cz: 'Ahoj' }));

    const out = await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour',
      sourceLanguage: 'fr',
      targetLanguages: ['zh-Hans', 'cs'],
    });

    expect(out).toEqual({ 'zh-Hans': '你好', cs: 'Ahoj' });
  });

  it('drops a code with no column rather than spreading it into Prisma', async () => {
    const key = await createApiKey();
    generateObject.mockResolvedValue(aiResult({ en: 'Hello', klingon: 'nuqneH' }));

    const out = await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour',
      sourceLanguage: 'fr',
      targetLanguages: ['en'],
    });

    expect(out).toEqual({ en: 'Hello' });
  });

  // The three shapes production answered with (Sentry I18N-SAAS-H). Each held the right
  // translations, and the strict record(string, string) schema threw them all away: the
  // string stayed untranslated and failed again on the next request.
  describe('a wrapped answer', () => {
    const wrapped = [
      {
        name: 'nested under the source language',
        sourceLanguage: 'fr' as const,
        targetLanguages: ['en' as const],
        answer: { fr: { en: 'I feel the satisfaction of success.' } },
        expected: { en: 'I feel the satisfaction of success.' },
      },
      {
        name: 'nested under a name of its own',
        sourceLanguage: 'en' as const,
        targetLanguages: ['it' as const, 'de' as const],
        answer: { dictionary: { it: 'È la prova.', de: 'Das ist der Test.' } },
        expected: { it: 'È la prova.', de: 'Das ist der Test.' },
      },
      {
        name: 'flat, with a schema keyword copied in',
        sourceLanguage: 'en' as const,
        targetLanguages: ['it' as const, 'de' as const],
        answer: { additionalProperties: false, it: 'Ognuna di queste.', de: 'Jede davon.' },
        expected: { it: 'Ognuna di queste.', de: 'Jede davon.' },
      },
    ];

    for (const { name, sourceLanguage, targetLanguages, answer, expected } of wrapped) {
      it(`passes the schema and keeps the translations: ${name}`, async () => {
        const key = await createApiKey();
        generateObject.mockResolvedValue(aiResult(answer));

        const out = await translateWithAI({
          i18nKeylessApiKey: key.key,
          key: 'Source',
          sourceLanguage,
          targetLanguages,
        });

        // generateObject is mocked: the schema it would validate with is checked here.
        expect(generateObject.mock.calls[0][0].schema.safeParse(answer).success).toBe(true);
        expect(out).toEqual(expected);
      });
    }

    // Mistral answered fr -> en this way 4 times out of 5 in a live run. The text is English
    // under the source code: written as is, it lands in the French cell.
    it('never returns a language that was not asked for', async () => {
      const key = await createApiKey();
      generateObject.mockResolvedValue(aiResult({ fr: 'I feel the satisfaction of success.' }));

      const out = await translateWithAI({
        i18nKeylessApiKey: key.key,
        key: 'Je ressens la satisfaction du succès.',
        sourceLanguage: 'fr',
        targetLanguages: ['en'],
      });

      expect(out).toEqual({});
    });

    it('prefers the flat translations when the top level already holds a target', async () => {
      const key = await createApiKey();
      generateObject.mockResolvedValue(aiResult({ en: 'Hello', notes: { en: 'Hi' } }));

      const out = await translateWithAI({
        i18nKeylessApiKey: key.key,
        key: 'Bonjour',
        sourceLanguage: 'fr',
        targetLanguages: ['en'],
      });

      expect(out).toEqual({ en: 'Hello' });
    });
  });

  // The system prompt used to be JSON.stringify of the Zod schema: its internals
  // (`_def`, `typeName`, `~standard`), which is what confused the model in the first place.
  it('sends no Zod internals in the system prompt', async () => {
    const key = await createApiKey();
    generateObject.mockResolvedValue(aiResult({ en: 'Hello' }));

    await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour',
      sourceLanguage: 'fr',
      targetLanguages: ['en'],
    });

    const system = generateObject.mock.calls[0][0].system;
    expect(system).not.toMatch(/_def|typeName|~standard/);
    expect(system).toContain('flat JSON object');
  });

  // Simplified and Traditional are not mutually readable, so the code alone is not enough
  // to tell the model which one is wanted.
  it('names Simplified and Traditional Chinese in the prompt', async () => {
    const key = await createApiKey();
    generateObject.mockResolvedValue(aiResult({ 'zh-Hant': '你好' }));

    await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour',
      sourceLanguage: 'fr',
      targetLanguages: ['zh-Hans', 'zh-Hant'],
    });

    const prompt = generateObject.mock.calls[0][0].prompt;
    expect(prompt).toContain('zh-Hans (Chinese (Simplified');
    expect(prompt).toContain('zh-Hant (Chinese (Traditional');
    // the model must still key its answer by the bare codes
    expect(prompt).toContain('as values: zh-Hans, zh-Hant.');
  });

  it('passes the context into the prompt, in French when the source is French', async () => {
    const key = await createApiKey();
    generateObject.mockResolvedValue(aiResult({ en: '8 AM' }));

    await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: '8 heures',
      sourceLanguage: 'fr',
      targetLanguages: ['en'],
      context: 'heure du jour',
    });

    expect(generateObject.mock.calls[0][0].prompt).toContain('Context in french: heure du jour');
  });

  it('records the LLM request and bills the api key', async () => {
    const key = await createApiKey();
    generateObject.mockResolvedValue(aiResult({ en: 'Hello' }));

    await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour',
      sourceLanguage: 'fr',
      targetLanguages: ['en'],
    });

    const requests = await prisma.lLMRequest.findMany({ where: { apiKey: key.key } });
    expect(requests).toHaveLength(1);
    expect(requests[0].totalTokens).toBe(30);

    const after = await prisma.translationsApiKeys.findUnique({ where: { key: key.key } });
    expect(after?.total_consumed_tokens).toBe(30);
    expect(after?.number_of_requests).toBe(1);
    expect(after?.number_of_translations).toBe(1);
  });

  it('swallows a model failure, returning {} and logging the failed request', async () => {
    const key = await createApiKey();
    generateObject.mockRejectedValue(new Error('mistral exploded'));

    const out = await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour',
      sourceLanguage: 'fr',
      targetLanguages: ['en'],
    });

    expect(out).toEqual({});
    const requests = await prisma.lLMRequest.findMany({ where: { apiKey: key.key } });
    expect(requests).toHaveLength(1);
    expect(requests[0].error).toMatch(/mistral exploded/);
  });

  it('does not bill the api key when the model failed', async () => {
    const key = await createApiKey();
    generateObject.mockRejectedValue(new Error('nope'));

    await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour',
      sourceLanguage: 'fr',
      targetLanguages: ['en'],
    });

    const after = await prisma.translationsApiKeys.findUnique({ where: { key: key.key } });
    expect(after?.total_consumed_tokens).toBe(0);
    expect(after?.number_of_requests).toBe(0);
  });

  it('labels the context in English when the source is not French', async () => {
    const key = await createApiKey();
    generateObject.mockResolvedValue(aiResult({ fr: '8 heures' }));

    await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: '8 hours',
      sourceLanguage: 'en',
      targetLanguages: ['fr'],
      context: 'time of day',
    });

    const prompt = generateObject.mock.calls[0][0].prompt;
    expect(prompt).toContain('Context: time of day');
    expect(prompt).not.toContain('Context in french');
  });

  it('omits the context clause entirely when none is given', async () => {
    const key = await createApiKey();
    generateObject.mockResolvedValue(aiResult({ en: 'Hello' }));

    await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour',
      sourceLanguage: 'fr',
      targetLanguages: ['en'],
    });

    expect(generateObject.mock.calls[0][0].prompt).not.toContain('Context');
  });

  it('bills one translation per target language', async () => {
    const key = await createApiKey();
    generateObject.mockResolvedValue(aiResult({ en: 'Hello', es: 'Hola', de: 'Hallo' }));

    await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour',
      sourceLanguage: 'fr',
      targetLanguages: ['en', 'es', 'de'],
    });

    const after = await prisma.translationsApiKeys.findUnique({ where: { key: key.key } });
    expect(after?.number_of_translations).toBe(3);
  });

  it('coalesces concurrent identical calls into one model call', async () => {
    const key = await createApiKey();
    generateObject.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return aiResult({ en: 'Hello' });
    });

    const params = {
      i18nKeylessApiKey: key.key,
      key: 'Bonjour',
      sourceLanguage: 'fr' as const,
      targetLanguages: ['en' as const],
    };
    const results = await Promise.all([
      translateWithAI(params),
      translateWithAI(params),
      translateWithAI(params),
    ]);

    expect(generateObject).toHaveBeenCalledTimes(1);
    for (const result of results) expect(result).toEqual({ en: 'Hello' });
  });

  it('never pre-limits: a burst of unique keys all reach the model concurrently', async () => {
    const key = await createApiKey();
    let active = 0;
    let peak = 0;
    generateObject.mockImplementation(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return aiResult({ en: 'Hello' });
    });

    const results = await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        translateWithAI({
          i18nKeylessApiKey: key.key,
          key: `Message unique ${i}`,
          sourceLanguage: 'fr',
          targetLanguages: ['en'],
        }),
      ),
    );

    expect(generateObject).toHaveBeenCalledTimes(25); // unique keys never coalesce
    expect(peak).toBe(25); // no queue of our own — Mistral decides what it can take
    for (const result of results) expect(result).toEqual({ en: 'Hello' });
  });

  it('rides out a Mistral rate limit: 429s are retried until they pass', async () => {
    const key = await createApiKey();
    const rateLimitError = Object.assign(new Error('rate limited'), { statusCode: 429 });
    generateObject
      .mockRejectedValueOnce(rateLimitError)
      .mockRejectedValueOnce(rateLimitError)
      .mockRejectedValueOnce(rateLimitError)
      .mockRejectedValueOnce(rateLimitError)
      .mockResolvedValue(aiResult({ en: 'Hello' }));

    const out = await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour sous la tempête',
      sourceLanguage: 'fr',
      targetLanguages: ['en'],
    });

    expect(out).toEqual({ en: 'Hello' });
    expect(generateObject).toHaveBeenCalledTimes(5); // 4 rejections survived, 5th passed
  });

  it('gives up on a persistent non-429 failure after the short schedule', async () => {
    const key = await createApiKey();
    generateObject.mockRejectedValue(Object.assign(new Error('boom'), { statusCode: 500 }));

    const out = await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour cassé',
      sourceLanguage: 'fr',
      targetLanguages: ['en'],
    });

    expect(out).toEqual({}); // graceful fallback, the row stays translatable later
    expect(generateObject).toHaveBeenCalledTimes(3); // 1 attempt + 2 retries
    // an outage is ours: the maintainer hears about it, the operator is not blamed
    expect(capture).toHaveBeenCalledTimes(1);
    expect(await latestProviderRefusal()).toBeNull();
  });
});

describe('translateWithAI — the provider refuses the operator (key, credits, model)', () => {
  // What the AI SDK threw in production (Sentry 7759649719): OpenAI answers an empty
  // balance with a 429, and generateObject wraps it in a RetryError.
  const noCredits = () =>
    Object.assign(new Error('Failed after 3 attempts. Last error: You have no credits remaining.'), {
      name: 'AI_RetryError',
      lastError: Object.assign(
        new Error('You have no credits remaining. Add credits to continue using the API.'),
        {
          name: 'AI_APICallError',
          statusCode: 429,
          responseBody: '{"error":{"code":"insufficient_quota"}}',
        },
      ),
    });

  it('an empty balance: no retry, no Sentry, the reason kept for the operator', async () => {
    const key = await createApiKey();
    generateObject.mockRejectedValue(noCredits());

    const out = await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour sans crédit',
      sourceLanguage: 'fr',
      targetLanguages: ['en'],
    });

    expect(out).toEqual({});
    expect(generateObject).toHaveBeenCalledTimes(1);
    expect(capture).not.toHaveBeenCalled();
    // the provider's own words, unwrapped from "Failed after 3 attempts"
    expect((await latestProviderRefusal())?.message).toBe(
      'You have no credits remaining. Add credits to continue using the API.',
    );
  });

  it('a wrong key (401): no retry, no Sentry', async () => {
    const key = await createApiKey();
    generateObject.mockRejectedValue(Object.assign(new Error('Unauthorized'), { statusCode: 401 }));

    await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour mauvaise clé',
      sourceLanguage: 'fr',
      targetLanguages: ['en'],
    });

    expect(generateObject).toHaveBeenCalledTimes(1);
    expect(capture).not.toHaveBeenCalled();
    expect((await latestProviderRefusal())?.message).toBe('Unauthorized');
  });

  it('a plain rate limit is still a rate limit, not a refusal', async () => {
    const key = await createApiKey();
    generateObject
      .mockRejectedValueOnce(Object.assign(new Error('Requests rate limit exceeded'), { statusCode: 429 }))
      .mockResolvedValue(aiResult({ en: 'Hello' }));

    await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour pressé',
      sourceLanguage: 'fr',
      targetLanguages: ['en'],
    });

    expect(generateObject).toHaveBeenCalledTimes(2);
    expect(await latestProviderRefusal()).toBeNull();
  });

  it('a call that passes clears the refusal — no state but the LLMRequest rows', async () => {
    const key = await createApiKey();
    await prisma.lLMRequest.create({
      data: {
        apiKey: key.key,
        user_request_primary_language: 'fr',
        user_request_target_languages: 'en',
        user_response_object: {},
        error: 'old news',
        finishReason: REFUSED_FINISH_REASON,
        created_at: new Date(Date.now() - 60_000),
      },
    });
    expect((await latestProviderRefusal())?.message).toBe('old news');
    generateObject.mockResolvedValue(aiResult({ en: 'Hello' }));

    await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Bonjour rechargé',
      sourceLanguage: 'fr',
      targetLanguages: ['en'],
    });

    expect(await latestProviderRefusal()).toBeNull();
  });

  it('a transient failure after a refusal does not hide it', async () => {
    const key = await createApiKey();
    generateObject.mockRejectedValueOnce(Object.assign(new Error('Unauthorized'), { statusCode: 401 }));
    await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Un',
      sourceLanguage: 'fr',
      targetLanguages: ['en'],
    });
    generateObject.mockRejectedValue(Object.assign(new Error('boom'), { statusCode: 500 }));
    await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Deux',
      sourceLanguage: 'fr',
      targetLanguages: ['en'],
    });

    expect((await latestProviderRefusal())?.message).toBe('Unauthorized');
  });
});

describe('translateWithAI — plurals and select (format)', () => {
  const RU =
    '{count, plural, one {{count} товар} few {{count} товара} many {{count} товаров} other {{count} товара}}';
  const FR = '{count, plural, one {{count} article} many {{count} articles} other {{count} articles}}';

  it('keeps the source language as a target and spells the CLDR categories per language in the prompt', async () => {
    const key = await createApiKey();
    generateObject.mockResolvedValue(aiResult({ fr: FR, ru: RU }));

    const out = await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: '{count} articles',
      sourceLanguage: 'fr',
      targetLanguages: ['fr', 'ru'],
      format: { plural: 'cardinal' },
    });

    expect(out).toEqual({ fr: FR, ru: RU });
    const prompt: string = generateObject.mock.calls[0][0].prompt;
    expect(prompt).toContain('Template: "{count} articles"');
    // each category with the numbers it covers: French `many` is not "the plural"
    expect(prompt).toContain('fr: many (1000000, 2000000, 10000000), one (0, 1), other (2, 3, 4, 5, 6)');
    expect(prompt).toContain(
      'ru: few (2, 3, 4, 22, 23), many (0, 5, 6, 7, 8), one (1, 21, 31, 41, 51), other (0.5, 1.5, 2.5)',
    );
    expect(prompt).toContain('`many` only covers round millions');
    expect(prompt).toContain('{count, plural, ...}');
    expect(prompt).toContain('never `#`');
    expect(prompt).toContain('as values: fr, ru.');
  });

  it('describes a select and its values, and nests a plural inside it', async () => {
    const key = await createApiKey();
    const msg =
      '{gender, select, male {{count, plural, one {a} many {b} other {c}}} female {{count, plural, one {a} many {b} other {c}}} other {{count, plural, one {a} many {b} other {c}}}}';
    generateObject.mockResolvedValue(aiResult({ fr: msg }));

    const out = await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: 'Il a {count} messages',
      sourceLanguage: 'fr',
      targetLanguages: ['fr'],
      format: { plural: 'cardinal', select: { gender: ['male', 'female'] } },
    });

    expect(out).toEqual({ fr: msg });
    const prompt: string = generateObject.mock.calls[0][0].prompt;
    expect(prompt).toContain('{gender, select, male {...} female {...} other {...}}');
    expect(prompt).toContain('Nest the plural block inside each select branch.');
  });

  it('asks again, for the failing languages only, when a message has the wrong categories', async () => {
    const key = await createApiKey();
    generateObject
      .mockResolvedValueOnce(
        aiResult({ fr: FR, ru: '{count, plural, one {{count} товар} other {{count} товара}}' }),
      )
      .mockResolvedValueOnce(aiResult({ ru: RU }));

    const out = await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: '{count} articles',
      sourceLanguage: 'fr',
      targetLanguages: ['fr', 'ru'],
      format: { plural: 'cardinal' },
    });

    expect(out).toEqual({ fr: FR, ru: RU });
    expect(generateObject).toHaveBeenCalledTimes(2);
    const retry: string = generateObject.mock.calls[1][0].prompt;
    expect(retry).toContain(
      '- ru: the plural categories for ru must be exactly: few, many, one, other (got: one, other)',
    );
    expect(retry).toContain('Return ONLY a JSON object with these keys: ru.');
    // both calls are billed
    const requests = await prisma.lLMRequest.findMany({ where: { apiKey: key.key } });
    expect(requests).toHaveLength(2);
    const after = await prisma.translationsApiKeys.findUnique({ where: { key: key.key } });
    expect(after?.number_of_requests).toBe(2);
  });

  it('repairs a merely incomplete plural after the retry, and drops what it cannot repair', async () => {
    const key = await createApiKey();
    const twoForms = '{count, plural, one {{count} article} other {{count} articles}}';
    generateObject
      .mockResolvedValueOnce(aiResult({ fr: twoForms, ru: 'просто текст' }))
      .mockResolvedValueOnce(aiResult({ fr: twoForms, ru: 'всё ещё текст' }));

    const out = await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: '{count} articles',
      sourceLanguage: 'fr',
      targetLanguages: ['fr', 'ru'],
      format: { plural: 'cardinal' },
    });

    expect(out.fr).toBe(
      '{count, plural, one {{count} article} other {{count} articles} many {{count} articles}}',
    );
    expect(out.ru).toBeUndefined();
  });

  it('a model failure in the format flow returns {} like the plain one', async () => {
    const key = await createApiKey();
    generateObject.mockRejectedValue(new Error('mistral exploded'));
    const out = await translateWithAI({
      i18nKeylessApiKey: key.key,
      key: '{count} articles',
      sourceLanguage: 'fr',
      targetLanguages: ['fr', 'ru'],
      format: { plural: 'cardinal' },
    });
    expect(out).toEqual({});
  });
});
