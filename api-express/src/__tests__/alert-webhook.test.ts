import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { rmSync } from 'node:fs';

/**
 * The operator's alert webhook: the AI provider refusing the calls (a wrong key, no
 * credits) reaches the operator — Slack, Discord, ntfy — once when it starts and once when
 * it ends, never on every call, and never the maintainer's Sentry.
 */

const generateObject = vi.hoisted(() => vi.fn());
vi.mock('ai', () => ({ generateObject }));
vi.mock('~/utils/ai-model', () => ({ translationModel: () => ({ modelId: 'gpt-4o-mini' }) }));

import { translateWithAI } from '~/utils/aiTranslation';
import { webhookRequest } from '~/service/alert-webhook';
import { resetSettingsCache, saveSettings, settingsPath } from '~/service/instance-settings';
import { createApiKey } from './helpers/factories';

const fetchMock = vi.fn();

const aiResult = (object: Record<string, string>) => ({
  object,
  response: { modelId: 'gpt-4o-mini', id: 'resp-1', timestamp: new Date() },
  finishReason: 'stop',
  usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
  warnings: [],
});
const noCredits = () =>
  Object.assign(new Error('You have no credits remaining.'), { name: 'AI_APICallError', statusCode: 429 });

beforeEach(() => {
  rmSync(settingsPath(), { force: true });
  resetSettingsCache();
  vi.stubEnv('ALERT_WEBHOOK_URL', '');
  generateObject.mockReset();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response('ok'));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function translate(apiKey: string, key: string) {
  return translateWithAI({ i18nKeylessApiKey: apiKey, key, sourceLanguage: 'en', targetLanguages: ['de'] });
}

const sentTexts = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).text as string);

describe('webhookRequest', () => {
  it('speaks each receiver: Slack text, Discord content, ntfy plain text, JSON otherwise', () => {
    expect(JSON.parse(webhookRequest('https://hooks.slack.com/services/T/B/x', 'hi').body)).toEqual({
      text: 'hi',
    });
    expect(JSON.parse(webhookRequest('https://discord.com/api/webhooks/1/x', 'hi').body)).toEqual({
      content: 'hi',
    });
    const ntfy = webhookRequest('https://ntfy.sh/my-secret-topic', 'hi');
    expect(ntfy.body).toBe('hi');
    expect(ntfy.headers['Content-Type']).toBe('text/plain');
    expect(JSON.parse(webhookRequest('https://n8n.example.com/webhook/1', 'hi').body)).toMatchObject({
      text: 'hi',
      content: 'hi',
      source: 'i18n-keyless',
    });
  });
});

describe('the alert on a change of state', () => {
  it('sends nothing when no webhook is set', async () => {
    const key = await createApiKey();
    generateObject.mockRejectedValue(noCredits());
    await translate(key.key, 'One');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('alerts once when the provider starts refusing, and once when it answers again', async () => {
    saveSettings({ alert_webhook_url: 'https://n8n.example.com/webhook/1' });
    const key = await createApiKey();

    generateObject.mockResolvedValueOnce(aiResult({ de: 'Eins' }));
    await translate(key.key, 'One');
    expect(fetchMock).not.toHaveBeenCalled(); // the first success is not news

    generateObject.mockRejectedValue(noCredits());
    await translate(key.key, 'Two');
    await translate(key.key, 'Three');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe('https://n8n.example.com/webhook/1');
    expect(sentTexts()[0]).toMatch(/refused a translation[\s\S]*You have no credits remaining\./);

    generateObject.mockReset();
    generateObject.mockResolvedValue(aiResult({ de: 'Vier' }));
    await translate(key.key, 'Four');
    await translate(key.key, 'Five');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(sentTexts()[1]).toMatch(/answers again/);
  });

  it('a failing webhook never fails the translation', async () => {
    saveSettings({ alert_webhook_url: 'https://n8n.example.com/webhook/1' });
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
    const key = await createApiKey();
    generateObject.mockRejectedValue(noCredits());
    await expect(translate(key.key, 'One')).resolves.toEqual({});
  });
});
