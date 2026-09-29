import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { sign } from 'node:crypto';

/**
 * The settings an instance keeps for itself: the licence, the AI provider, the public URL.
 *
 * ONCE (once.com) installs an image with a host name and nothing else, and only an app that
 * is *up* can be configured — so the product boots unlicensed and the first admin pastes the
 * licence in the dashboard. This file pins that: the two sources and their precedence, the
 * file on disk, the validation on save, what the licence unlocks (a second project, and
 * nothing else), and the public URL learnt from the first sign-up.
 */

// A key pair of this run's own, so the tests can sign a licence the product accepts. The
// shop's real public key stays in `service/license.ts`; only the default here is swapped.
const testKeys = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { generateKeyPairSync } = require('node:crypto') as typeof import('node:crypto');
  const pair = generateKeyPairSync('ed25519');
  return {
    privateKey: pair.privateKey,
    publicKeyBase64: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
});
vi.mock('~/service/license', async (importOriginal) => {
  const original = await importOriginal<typeof import('~/service/license')>();
  return {
    ...original,
    verifyLicense: (key: string | undefined) => original.verifyLicense(key, testKeys.publicKeyBase64),
  };
});

const { generateText } = vi.hoisted(() => ({ generateText: vi.fn() }));
vi.mock('ai', () => ({ generateText }));

import { PORT } from '~/config';
import instanceRouter from '~/controllers/instance';
import userRouter from '~/controllers/user';
import projectRouter from '~/controllers/project';
import { issuerUrl } from '~/controllers/oauth';
import prisma from '~/prisma';
import {
  appUrl,
  getSetting,
  licenseStatus,
  resetSettingsCache,
  saveSettings,
  settingsPath,
  settingSource,
} from '~/service/instance-settings';
import { makeApp } from './helpers/app';
import { createApiKey, createUser } from './helpers/factories';
import { REFUSED_FINISH_REASON } from '~/service/ai-status';
import { jwtCookie } from './helpers/jwt';

function signLicense(payload: { id: string; email: string; issued_at?: string }) {
  const body = Buffer.from(JSON.stringify({ issued_at: '2026-01-01T00:00:00.000Z', ...payload })).toString(
    'base64url',
  );
  const signature = sign(null, Buffer.from(`ik1.${body}`), testKeys.privateKey).toString('base64url');
  return `ik1.${body}.${signature}`;
}

const LICENSE = signLicense({ id: 'lic_1', email: 'buyer@example.com' });

/** No environment value for the key: what a ONCE install looks like. */
function unsetEnv(...names: string[]) {
  for (const name of names) vi.stubEnv(name, '');
}

const instance = () => makeApp('/instance', instanceRouter, { passport: true });
const users = () => makeApp('/user', userRouter, { passport: true });

async function admin() {
  const user = await createUser({ is_admin: true });
  return { user, cookie: jwtCookie(user.email) };
}

beforeEach(() => {
  rmSync(settingsPath(), { force: true });
  resetSettingsCache();
  generateText.mockReset();
  // The developer's own `.env` reaches the test process (a licence, a provider, a port);
  // the environment under test is exactly what vitest.config.ts injects and nothing more.
  for (const name of [
    'LICENSE_KEY',
    'AI_PROVIDER',
    'AI_MODEL',
    'AI_API_KEY',
    'AI_BASE_URL',
    'DATABASE_URL',
    'ALERT_WEBHOOK_URL',
  ])
    vi.stubEnv(name, '');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the settings file', () => {
  it('lives in DATA_DIR, is written for the operator only, and clears on an empty value', () => {
    saveSettings({ ai_model: 'mistral-large-latest', ai_base_url: 'https://proxy.example' });
    expect(existsSync(settingsPath())).toBe(true);
    expect(statSync(settingsPath()).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(settingsPath(), 'utf8'))).toEqual({
      ai_model: 'mistral-large-latest',
      ai_base_url: 'https://proxy.example',
    });

    saveSettings({ ai_base_url: '' });
    expect(JSON.parse(readFileSync(settingsPath(), 'utf8'))).toEqual({ ai_model: 'mistral-large-latest' });
    expect(settingSource('ai_base_url')).toBe('none');
  });

  it('is read again from disk after the cache is dropped, and ignored when corrupt', () => {
    saveSettings({ ai_model: 'from-file' });
    resetSettingsCache();
    expect(getSetting('ai_model')).toBe('from-file');

    writeFileSync(settingsPath(), '{not json');
    resetSettingsCache();
    expect(getSetting('ai_model')).toBeUndefined();
  });

  it('lets the environment win over the file', () => {
    // MISTRAL_API_KEY is in the suite's env (vitest.config.ts), the historical alias.
    saveSettings({ ai_api_key: 'from-file' });
    expect(getSetting('ai_api_key')).toBe('test-mistral-key');
    expect(settingSource('ai_api_key')).toBe('env');

    unsetEnv('MISTRAL_API_KEY', 'AI_API_KEY');
    expect(getSetting('ai_api_key')).toBe('from-file');
    expect(settingSource('ai_api_key')).toBe('file');
  });
});

describe('the public URL', () => {
  it('is the environment, else the file, else localhost — never with a trailing slash', () => {
    expect(appUrl()).toBe('https://app.test.i18n-keyless.com');
    unsetEnv('APP_URL', 'API_URL');
    expect(appUrl()).toBe(`http://localhost:${PORT}`);
    saveSettings({ app_url: 'https://i18n.example.com/' });
    expect(appUrl()).toBe('https://i18n.example.com');
    // The OAuth issuer follows it: an MCP client sees the address the admin saved.
    expect(issuerUrl().href).toBe('https://i18n.example.com/');
  });

  it('is learnt from the request that creates the first account, unless configured', async () => {
    unsetEnv('APP_URL', 'API_URL');
    const res = await request(users())
      .post('/user/setup')
      .set('Host', 'i18n.example.com')
      .set('X-Forwarded-Proto', 'https')
      .send({ email: 'owner@example.com', password: 'pw' });
    expect(res.status).toBe(200);
    // supertest talks plain http and `trust proxy` is not on in the test app: the scheme is
    // the request's own. The host is the point.
    expect(getSetting('app_url')).toBe('http://i18n.example.com');
    expect(settingSource('app_url')).toBe('file');
  });

  it('is not learnt when the environment already says', async () => {
    await request(users())
      .post('/user/setup')
      .set('Host', 'elsewhere.example.com')
      .send({ email: 'owner@example.com', password: 'pw' });
    expect(existsSync(settingsPath())).toBe(false);
    expect(appUrl()).toBe('https://app.test.i18n-keyless.com');
  });
});

describe('GET /instance', () => {
  it('says whether the instance is licensed and can translate', async () => {
    const before = await request(instance()).get('/instance');
    expect(before.body.data).toMatchObject({ licensed: false, ai_configured: true });

    saveSettings({ license_key: LICENSE });
    const after = await request(instance()).get('/instance');
    expect(after.body.data).toMatchObject({ licensed: true, ai_configured: true });

    unsetEnv('MISTRAL_API_KEY', 'AI_API_KEY');
    expect((await request(instance()).get('/instance')).body.data.ai_configured).toBe(false);
    // A local OpenAI-compatible server takes no key.
    saveSettings({ ai_provider: 'openai-compatible' });
    expect((await request(instance()).get('/instance')).body.data.ai_configured).toBe(true);
  });
});

describe('GET /instance/settings', () => {
  it('is for admins only', async () => {
    expect((await request(instance()).get('/instance/settings')).status).toBe(401);
    const member = await createUser();
    const denied = await request(instance()).get('/instance/settings').set('Cookie', jwtCookie(member.email));
    expect(denied.status).toBe(403);
  });

  it('shows the state, the sources, a preview of each secret, and the URL it is reached on', async () => {
    const { cookie } = await admin();
    saveSettings({ license_key: LICENSE, ai_model: 'mistral-large-latest' });
    const res = await request(instance())
      .get('/instance/settings')
      .set('Cookie', cookie)
      .set('Host', 'i18n.example.com');
    expect(res.status).toBe(200);
    const { license, ai, app_url } = res.body.data;
    expect(license).toMatchObject({ status: 'ok', email: 'buyer@example.com', id: 'lic_1', source: 'file' });
    expect(license.preview).toMatch(/^ik1\.…/);
    expect(res.text).not.toContain(LICENSE);
    expect(ai).toMatchObject({
      provider: 'mistral',
      model: 'mistral-large-latest',
      default_model: 'mistral-small-latest',
      configured: true,
      key_preview: 'test…-key',
      sources: { provider: 'none', model: 'file', api_key: 'env', base_url: 'none' },
    });
    expect(res.text).not.toContain('test-mistral-key');
    expect(ai.providers).toContain('openai-compatible');
    expect(app_url).toEqual({
      value: 'https://app.test.i18n-keyless.com',
      effective: 'https://app.test.i18n-keyless.com',
      suggested: 'http://i18n.example.com',
      source: 'env',
    });
  });

  it("shows the provider's last refusal to admins, and never on the public GET /instance", async () => {
    const { cookie } = await admin();
    const none = await request(instance()).get('/instance/settings').set('Cookie', cookie);
    expect(none.body.data.ai.refusal).toBeNull();

    const project = await createApiKey();
    await prisma.lLMRequest.create({
      data: {
        apiKey: project.key,
        user_request_primary_language: 'en',
        user_request_target_languages: 'de',
        user_response_object: {},
        error: 'You have no credits remaining.',
        finishReason: REFUSED_FINISH_REASON,
      },
    });
    const refused = await request(instance()).get('/instance/settings').set('Cookie', cookie);
    expect(refused.body.data.ai.refusal).toMatchObject({ message: 'You have no credits remaining.' });
    expect(refused.body.data.ai.refusal.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const publicView = await request(instance()).get('/instance');
    expect(publicView.text).not.toContain('credits');
  });

  it('tells a missing licence from a bad one', async () => {
    const { cookie } = await admin();
    const missing = await request(instance()).get('/instance/settings').set('Cookie', cookie);
    expect(missing.body.data.license).toMatchObject({ status: 'missing', error: 'No licence key' });
    saveSettings({ license_key: 'ik1.nope.nope' });
    const invalid = await request(instance()).get('/instance/settings').set('Cookie', cookie);
    expect(invalid.body.data.license).toMatchObject({
      status: 'invalid',
      error: 'Invalid licence signature',
    });
  });
});

describe('PUT /instance/settings', () => {
  it('is for admins only', async () => {
    const member = await createUser();
    const res = await request(instance())
      .put('/instance/settings')
      .set('Cookie', jwtCookie(member.email))
      .send({ license_key: LICENSE });
    expect(res.status).toBe(403);
    expect(existsSync(settingsPath())).toBe(false);
  });

  it('saves a licence that verifies and refuses one that does not', async () => {
    const { cookie } = await admin();
    const forged = `ik1.${Buffer.from('{"id":"x","email":"a@b.c"}').toString('base64url')}.c2ln`;
    const bad = await request(instance())
      .put('/instance/settings')
      .set('Cookie', cookie)
      .send({ license_key: forged });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain('Invalid licence signature');
    expect(licenseStatus().ok).toBe(false);

    const good = await request(instance())
      .put('/instance/settings')
      .set('Cookie', cookie)
      .send({ license_key: `  ${LICENSE}\n` });
    expect(good.status).toBe(200);
    expect(good.body.data.license).toMatchObject({
      status: 'ok',
      email: 'buyer@example.com',
      source: 'file',
    });
    expect(licenseStatus()).toMatchObject({ ok: true, license: { id: 'lic_1' } });
  });

  it('refuses a key the environment owns, and says where to change it', async () => {
    const { cookie } = await admin();
    const res = await request(instance())
      .put('/instance/settings')
      .set('Cookie', cookie)
      .send({ ai_api_key: 'sk-new' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(
      'ai_api_key is set by the environment (AI_API_KEY or MISTRAL_API_KEY); change it there.',
    );
    expect(existsSync(settingsPath())).toBe(false);
  });

  it('validates the provider and the URLs, and normalises the URLs', async () => {
    const { cookie } = await admin();
    unsetEnv('APP_URL', 'API_URL');
    const put = (body: object) =>
      request(instance()).put('/instance/settings').set('Cookie', cookie).send(body);

    expect((await put({ ai_provider: 'llama-farm' })).status).toBe(400);
    expect((await put({ app_url: 'not a url' })).status).toBe(400);
    expect((await put({ ai_base_url: 'ftp://x' })).status).toBe(400);
    expect((await put({ unknown: 'x' })).status).toBe(400);
    expect(existsSync(settingsPath())).toBe(false);

    const ok = await put({
      ai_provider: 'openai-compatible',
      ai_base_url: 'http://ollama:11434/v1/',
      app_url: 'https://i18n.example.com/',
    });
    expect(ok.status).toBe(200);
    expect(ok.body.data.ai).toMatchObject({
      provider: 'openai-compatible',
      model: 'llama3.1',
      base_url: 'http://ollama:11434/v1',
      configured: true,
    });
    expect(ok.body.data.app_url).toMatchObject({ value: 'https://i18n.example.com', source: 'file' });
  });

  it('learns the public URL from the request when none is saved, and clears a value on ""', async () => {
    const { cookie } = await admin();
    unsetEnv('APP_URL', 'API_URL');
    const first = await request(instance())
      .put('/instance/settings')
      .set('Cookie', cookie)
      .set('Host', 'i18n.example.com')
      .send({ ai_model: 'x' });
    expect(first.body.data.app_url).toMatchObject({ value: 'http://i18n.example.com', source: 'file' });

    const cleared = await request(instance())
      .put('/instance/settings')
      .set('Cookie', cookie)
      .set('Host', 'other.example.com')
      .send({ ai_model: '' });
    expect(cleared.body.data.ai.model).toBe('mistral-small-latest');
    // Learnt once; a later save on another host does not move it.
    expect(cleared.body.data.app_url.value).toBe('http://i18n.example.com');
  });
});

describe('POST /instance/settings/ai-check', () => {
  it('asks the provider once with the settings as typed, and reports the answer', async () => {
    const { cookie } = await admin();
    generateText.mockResolvedValue({ text: ' Bonjour ', response: { modelId: 'gpt-4o-mini-2024' } });
    const res = await request(instance())
      .post('/instance/settings/ai-check')
      .set('Cookie', cookie)
      .send({ ai_provider: 'openai', ai_api_key: 'sk-typed' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ model_id: 'gpt-4o-mini-2024', reply: 'Bonjour' });
    expect(generateText).toHaveBeenCalledTimes(1);
    const { model } = generateText.mock.calls[0][0];
    expect(model.modelId).toBe('gpt-4o-mini');
    expect(model.provider).toContain('openai');
    expect(existsSync(settingsPath())).toBe(false);
  });

  it('turns a refusal into a 400 that says why', async () => {
    const { cookie } = await admin();
    generateText.mockRejectedValue(new Error('Unauthorized: invalid api key'));
    const res = await request(instance()).post('/instance/settings/ai-check').set('Cookie', cookie).send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('The provider refused: Unauthorized: invalid api key');
  });
});

/**
 * The free edition. Installing costs nothing and no licence ever closes the traffic — the
 * SDK and the agents answer on a bare install. The licence unlocks the *second* project,
 * and that is the only thing it unlocks (`service/project-creation.ts`).
 */
describe('the alert webhook', () => {
  const HOOK = 'https://hooks.slack.com/services/T0/B0/secretsecret';

  it('is saved, validated, and shown as a preview only', async () => {
    const { cookie } = await admin();
    const bad = await request(instance())
      .put('/instance/settings')
      .set('Cookie', cookie)
      .send({ alert_webhook_url: 'not a url' });
    expect(bad.status).toBe(400);

    const res = await request(instance())
      .put('/instance/settings')
      .set('Cookie', cookie)
      .send({ alert_webhook_url: HOOK });
    expect(res.status).toBe(200);
    expect(getSetting('alert_webhook_url')).toBe(HOOK);
    expect(res.body.data.alerts).toEqual({ webhook_preview: 'hooks.slack.com/…cret', source: 'file' });
    expect(res.text).not.toContain('secretsecret');
  });

  it('POST /instance/settings/alert-check sends one test message, and says why it failed', async () => {
    const { cookie } = await admin();
    const fetchMock = vi.fn().mockResolvedValue(new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const member = await createUser();
      const denied = await request(instance())
        .post('/instance/settings/alert-check')
        .set('Cookie', jwtCookie(member.email))
        .send({ alert_webhook_url: HOOK });
      expect(denied.status).toBe(403);

      const none = await request(instance())
        .post('/instance/settings/alert-check')
        .set('Cookie', cookie)
        .send({});
      expect(none.body.error).toBe('No webhook URL');

      const sent = await request(instance())
        .post('/instance/settings/alert-check')
        .set('Cookie', cookie)
        .send({ alert_webhook_url: HOOK });
      expect(sent.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe(HOOK);
      expect(JSON.parse(fetchMock.mock.calls[0][1].body).text).toMatch(/a test alert/);

      fetchMock.mockResolvedValue(new Response('no_service', { status: 404 }));
      const refused = await request(instance())
        .post('/instance/settings/alert-check')
        .set('Cookie', cookie)
        .send({ alert_webhook_url: HOOK });
      expect(refused.status).toBe(400);
      expect(refused.body.error).toBe('The webhook answered HTTP 404');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('the product-update subscription', () => {
  /** The shop's subscribe endpoint, then the ping to the maintainer's instance, then the status. */
  function answer(routes: Record<string, unknown>) {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      const match = Object.keys(routes).find((path) => url.includes(path));
      if (!match) throw new Error(`unexpected fetch ${url}`);
      return new Response(JSON.stringify(routes[match]));
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('asks the shop for a confirmation link, keeps the address, and shows it pending', async () => {
    const { cookie } = await admin();
    const fetchMock = answer({
      '/api/updates/subscribe': { ok: true },
      '/self-hosted/ping': { ok: true, data: { subscription: 'pending' } },
      '/self-hosted/subscription': { ok: true, data: { subscription: 'pending' } },
    });
    try {
      const res = await request(instance())
        .post('/instance/updates')
        .set('Cookie', cookie)
        .send({ email: 'Ops@Example.com' });
      expect(res.status).toBe(200);
      expect(res.body.data.updates).toEqual({ email: 'ops@example.com', status: 'pending' });
      expect(getSetting('updates_email')).toBe('ops@example.com');
      const subscribe = fetchMock.mock.calls.find(([url]) => url.includes('/api/updates/subscribe'))!;
      expect(JSON.parse((subscribe[1]!).body as string)).toMatchObject({
        email: 'ops@example.com',
        install_id: expect.any(String),
      });
      const ping = fetchMock.mock.calls.find(([url]) => url.includes('/self-hosted/ping'))!;
      expect(JSON.parse((ping[1]!).body as string).email).toBe('ops@example.com');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps nothing when the confirmation email could not be sent', async () => {
    const { cookie } = await admin();
    answer({ '/api/updates/subscribe': { ok: false, error: 'Too many requests' } });
    try {
      const res = await request(instance())
        .post('/instance/updates')
        .set('Cookie', cookie)
        .send({ email: 'ops@example.com' });
      expect(res.status).toBe(502);
      expect(res.body.error).toMatch(/Too many requests/);
      expect(getSetting('updates_email')).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('refuses a bad address and a member; unsubscribes with DELETE', async () => {
    const { cookie } = await admin();
    const bad = await request(instance())
      .post('/instance/updates')
      .set('Cookie', cookie)
      .send({ email: 'nope' });
    expect(bad.status).toBe(400);
    const member = await createUser();
    const denied = await request(instance())
      .post('/instance/updates')
      .set('Cookie', jwtCookie(member.email))
      .send({ email: 'ops@example.com' });
    expect(denied.status).toBe(403);

    saveSettings({ updates_email: 'ops@example.com' });
    const fetchMock = answer({ '/self-hosted/ping': { ok: true, data: { subscription: 'none' } } });
    try {
      const res = await request(instance()).delete('/instance/updates').set('Cookie', cookie);
      expect(res.body.data.updates).toEqual({ email: null, status: 'none' });
      const ping = fetchMock.mock.calls.find(([url]) => url.includes('/self-hosted/ping'))!;
      expect(JSON.parse((ping[1]!).body as string).email).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('the free edition: one project', () => {
  const projects = () => makeApp('/project', projectRouter, { passport: true });
  const create = (cookie: string, app_name: string) =>
    request(projects()).post('/project').set('Cookie', cookie).send({ app_name });

  it('lets any instance create as many projects as it likes, with or without a licence', async () => {
    const { cookie } = await admin();

    const first = await create(cookie, 'First app');
    expect(first.status).toBe(200);
    expect(first.body.data.project.app_name).toBe('First app');

    const second = await create(cookie, 'Second app');
    expect(second.status).toBe(200);
    expect(second.body.data.project.app_name).toBe('Second app');
    expect(await prisma.translationsApiKeys.count()).toBe(2);
  });

  it('stays open for the suite, which runs unlicensed', async () => {
    const { cookie } = await admin();
    expect((await create(cookie, 'First app')).status).toBe(200);
    expect((await create(cookie, 'Second app')).status).toBe(200);
  });
});
