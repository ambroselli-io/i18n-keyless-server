import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import { rmSync } from 'node:fs';

// The MCP tools reach the same side effects the dashboard does; none may leave the test.
const translateWithAI = vi.hoisted(() => vi.fn());
vi.mock('~/utils/aiTranslation', () => ({ translateWithAI }));

import mcpRouter from '~/controllers/mcp';
import { sendError } from '~/middlewares/errors';
import { SCOPES } from '~/service/oauth-provider';
import { sha256 } from '~/service/crypto';
import prisma from '~/prisma';
import { licenseGate } from '~/service/project-creation';
import { resetSettingsCache, settingsPath } from '~/service/instance-settings';
import { createApiKey, createFrenchRow, createUser, findRow, linkUserToProject } from './helpers/factories';

/**
 * The MCP endpoint (MCP_PLAN.md): one stateless JSON-RPC call per request, guarded by the
 * OAuth bearer token, tools registered by scope. Tokens are seeded straight into the
 * table — the flow that mints them is covered by `oauth.test.ts`.
 *
 * Needs the OAuth tables: `npm run prisma-create-migration -- oauth_mcp` first.
 */

function app() {
  const a = express();
  a.use('/mcp', express.json({ limit: '5mb' }), mcpRouter);
  a.use(sendError);
  return a;
}

let seq = 0;

/** A live access token bound to `email` and `apiKey`, as `/token` would have issued it. */
async function mintToken(email: string, apiKey: string, scopes: readonly string[] = SCOPES) {
  seq += 1;
  const accessToken = `access-${seq}-${Math.random().toString(36).slice(2)}`;
  await prisma.oAuthClient.upsert({
    where: { client_id: 'test-client' },
    create: {
      client_id: 'test-client',
      // JSON-encoded, as the provider stores them (SQLite has no list columns).
      redirect_uris: JSON.stringify(['http://localhost/cb']),
      grant_types: '[]',
      response_types: '[]',
    },
    update: {},
  });
  await prisma.oAuthToken.create({
    data: {
      access_token_hash: sha256(accessToken),
      refresh_token_hash: sha256(`refresh-${accessToken}`),
      client_id: 'test-client',
      user_email: email,
      api_key: apiKey,
      scopes: JSON.stringify(scopes),
      access_expires_at: new Date(Date.now() + 60 * 60 * 1000),
      expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    },
  });
  return accessToken;
}

/** A user owning an activated French project with one row, and a token for it. */
async function project(scopes: readonly string[] = SCOPES) {
  const user = await createUser();
  const key = await createApiKey({ email: user.email, primary_language: 'fr', supported_languages: 'en,es' });
  await linkUserToProject(user.email, key.key);
  const row = await createFrenchRow(key.key, { fr: 'Bonjour', en: 'Hello', es: null });
  const token = await mintToken(user.email, key.key, scopes);
  return { user, key, row, token };
}

let rpcId = 0;
async function rpc(token: string | null, method: string, params: Record<string, unknown> = {}) {
  rpcId += 1;
  let req = request(app())
    .post('/mcp')
    .set('Accept', 'application/json, text/event-stream')
    .set('Content-Type', 'application/json');
  if (token) req = req.set('Authorization', `Bearer ${token}`);
  return req.send({ jsonrpc: '2.0', id: rpcId, method, params });
}

async function listTools(token: string): Promise<string[]> {
  const res = await rpc(token, 'tools/list');
  expect(res.status).toBe(200);
  return (res.body.result.tools as Array<{ name: string }>).map((t) => t.name).sort();
}

async function callTool(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await rpc(token, 'tools/call', { name, arguments: args });
  expect(res.status).toBe(200);
  const result = res.body.result as { isError?: boolean; content: Array<{ type: string; text: string }> };
  const text = result.content.map((c) => c.text).join('\n');
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // plain text tools (get_started)
  }
  return { isError: !!result.isError, text, json: json as any };
}

const READ_TOOLS = [
  'export_bundle',
  'get_project',
  'get_started',
  'get_translation',
  'list_languages',
  'list_projects',
  'list_translations',
  'search_docs',
];
const WRITE_TOOLS = [
  'delete_translation',
  'migrate_translation',
  'override_translation',
  'set_project_languages',
  'translate',
];
const ACCOUNT_TOOLS = ['create_project', 'invite_member', 'remove_member'];

beforeEach(() => {
  translateWithAI.mockReset();
  translateWithAI.mockImplementation(async ({ targetLanguages, key }) =>
    Object.fromEntries(targetLanguages.map((l: string) => [l, `${l.toUpperCase()}:${key}`])),
  );
});

describe('the endpoint', () => {
  it('401s without a token, with the WWW-Authenticate header that starts discovery', async () => {
    const res = await rpc(null, 'tools/list');
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toMatch(/^Bearer /);
    expect(res.headers['www-authenticate']).toContain('resource_metadata="');
    expect(res.headers['www-authenticate']).toContain('/.well-known/oauth-protected-resource/mcp');
  });

  it('401s a token nobody minted', async () => {
    const res = await rpc('nope', 'tools/list');
    expect(res.status).toBe(401);
  });

  it('is stateless: GET redirects to the tool listing, DELETE is 405', async () => {
    expect((await request(app()).get('/mcp')).status).toBe(302);
    expect((await request(app()).delete('/mcp')).status).toBe(405);
  });

  it('serves the public tool listing at GET /mcp/tools', async () => {
    const res = await request(app()).get('/mcp/tools');
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('i18n-keyless');
    expect(res.body.tools.length).toBeGreaterThan(0);
    const names = res.body.tools.map((t: { name: string }) => t.name);
    expect(names).toContain('get_project');
    expect(names).toContain('translate');
    expect(names).toContain('search_docs');
  });

  it('lists in public exactly the tools a full grant is offered, with the scope that gates each', async () => {
    // PUBLIC_TOOLS in controllers/mcp.ts is a hand-written copy of the registerTool calls.
    // This is the only place the two are compared: a tool added to one and not the other
    // fails here.
    const listing = (await request(app()).get('/mcp/tools')).body.tools as Array<{
      name: string;
      scope: string;
    }>;
    const scopes = { 'i18n:read': ['i18n:read'], 'i18n:write': ['i18n:read', 'i18n:write'] } as const;
    const registered = await listTools((await project()).token);
    expect(listing.map((t) => t.name).sort()).toEqual(registered);

    for (const [scope, grant] of Object.entries(scopes)) {
      const offered = await listTools((await project(grant)).token);
      const listedUnder = listing.filter((t) => t.scope === scope).map((t) => t.name);
      for (const name of listedUnder) {
        expect(
          offered,
          `${name} is listed under ${scope} but a ${grant.join('+')} grant is not offered it`,
        ).toContain(name);
      }
    }
  });

  it('answers initialize without a session id', async () => {
    const { token } = await project();
    const res = await rpc(token, 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    expect(res.status).toBe(200);
    expect(res.body.result.serverInfo.name).toBe('i18n-keyless');
    expect(res.headers['mcp-session-id']).toBeUndefined();
  });
});

describe('tools/list by scope', () => {
  it('lists only the read tools for a read-only grant', async () => {
    const { token } = await project(['i18n:read']);
    expect(await listTools(token)).toEqual(READ_TOOLS);
  });

  it('lists read and write tools, but no account tool, for a read+write grant', async () => {
    const { token } = await project(['i18n:read', 'i18n:write']);
    expect(await listTools(token)).toEqual([...READ_TOOLS, ...WRITE_TOOLS].sort());
  });

  it('lists everything for a full grant', async () => {
    const { token } = await project();
    expect(await listTools(token)).toEqual([...READ_TOOLS, ...WRITE_TOOLS, ...ACCOUNT_TOOLS].sort());
  });

  it('refuses a call to a tool the grant does not cover', async () => {
    const { token, row } = await project(['i18n:read']);
    const res = await rpc(token, 'tools/call', {
      name: 'delete_translation',
      arguments: { id: row.id, confirm: true },
    });
    // an unknown tool is a JSON-RPC error, not a silent no-op
    expect(res.body.error ?? res.body.result?.isError).toBeTruthy();
    expect(await prisma.translations.count()).toBe(1);
  });
});

describe('read tools', () => {
  it('get_project exposes the public key and never the private one', async () => {
    const { token, key, user } = await project();
    const { json } = await callTool(token, 'get_project');
    expect(json.key).toBe(key.key);
    expect(json.app_name).toBe(key.app_name);
    expect(json.primary_language).toBe('fr');
    expect(json.supported_languages).toEqual(['en', 'es']);
    expect(json.translations_count).toBe(1);
    expect(json.user).toBe(user.email);
    expect(JSON.stringify(json)).not.toContain(key.private_key);
  });

  it('list_projects flags the project the token is bound to', async () => {
    const { token, key, user } = await project();
    const other = await createApiKey({ email: user.email });
    await linkUserToProject(user.email, other.key);
    const { json } = await callTool(token, 'list_projects');
    const byKey = Object.fromEntries(json.projects.map((p: any) => [p.key, p.bound_to_this_token]));
    expect(byKey).toEqual({ [key.key]: true, [other.key]: false });
  });

  it('list_translations returns the seeded row in v3 shape, with no 30-day filter', async () => {
    const { token, key } = await project();
    await createFrenchRow(key.key, { fr: 'Vieux', en: 'Old', last_used_at: '2020-01-01' });
    const { json } = await callTool(token, 'list_translations');
    expect(json.translations).toHaveLength(2);
    expect(json.translations[0]).toMatchObject({
      fr: 'Bonjour',
      en: 'Hello',
      context: '',
      namespace: 'default',
    });
    expect(json.cursor).toBeNull();
  });

  it('list_translations paginates with a cursor, capped at 100', async () => {
    const { token, key } = await project();
    for (let i = 0; i < 3; i += 1) await createFrenchRow(key.key, { fr: `Ligne ${i}` });
    const first = await callTool(token, 'list_translations', { limit: 2 });
    expect(first.json.translations).toHaveLength(2);
    expect(first.json.cursor).toBe(first.json.translations[1].id);
    const second = await callTool(token, 'list_translations', { limit: 2, cursor: first.json.cursor });
    expect(second.json.translations).toHaveLength(2);
    expect(second.json.cursor).toBeNull();
    const capped = await callTool(token, 'list_translations', { limit: 1000 });
    expect(capped.isError).toBe(true);
  });

  it('list_translations missingOnly keeps rows with an empty supported language', async () => {
    const { token, key } = await project();
    await createFrenchRow(key.key, { fr: 'Complet', en: 'Complete', es: 'Completo' });
    const { json } = await callTool(token, 'list_translations', { missingOnly: true });
    expect(json.translations.map((t: any) => t.fr)).toEqual(['Bonjour']);
    const byLang = await callTool(token, 'list_translations', { missingOnly: true, language: 'en' });
    expect(byLang.json.translations).toHaveLength(0);
  });

  it('export_bundle returns the files a build commits, in v3 shape', async () => {
    const { token, key } = await project();
    await createFrenchRow(key.key, { fr: 'Panier', en: 'Cart', es: 'Cesta', namespace: 'checkout' });
    const { json } = await callTool(token, 'export_bundle');
    expect(json.directory).toBe('i18n-keyless');
    expect(Object.keys(json.files).sort()).toEqual(
      ['manifest.json', 'default/en.json', 'default/es.json', 'default/fr.json', 'checkout/en.json', 'checkout/es.json', 'checkout/fr.json'].sort(),
    );
    expect(json.files['default/en.json']).toEqual({ Bonjour: 'Hello' });
    expect(json.files['manifest.json'].namespaces.checkout.languages).toEqual(['en', 'es', 'fr']);

    const only = await callTool(token, 'export_bundle', { namespaces: ['checkout'] });
    expect(Object.keys(only.json.files)).not.toContain('default/en.json');
  });

  it('get_translation finds a row by its source text', async () => {
    const { token } = await project();
    const { json } = await callTool(token, 'get_translation', { sourceText: 'Bonjour' });
    expect(json.translation).toMatchObject({ fr: 'Bonjour', en: 'Hello' });
    const miss = await callTool(token, 'get_translation', { sourceText: 'Nope' });
    expect(miss.json.translation).toBeNull();
  });

  it('get_started fills the prompt with the project', async () => {
    const { token, key } = await project();
    const { text } = await callTool(token, 'get_started', { framework: 'react' });
    expect(text).toContain(`API_KEY: "${key.key}"`);
    expect(text).toContain('primary: "fr"');
    expect(text).toContain('"es"');
    expect(text).not.toContain(key.private_key);
  });

  it('list_languages resolves a BCP-47 tag', async () => {
    const { token } = await project();
    const { json } = await callTool(token, 'list_languages', { query: 'pt-BR' });
    expect(json.resolved).toBe('pt-BR');
    expect(json.languages).toHaveLength(48);
    expect(json.languages.find((l: any) => l.code === 'zh-Hans')).toMatchObject({
      app_store_locale: expect.any(String),
    });
  });
});

describe('write tools', () => {
  it('migrate_translation creates the row from an existing dictionary, with no AI call', async () => {
    const { token, key } = await project();
    const { json } = await callTool(token, 'migrate_translation', {
      sourceText: 'Se connecter',
      translations: { en: 'Sign in', es: 'Iniciar sesión' },
    });
    expect(json.created).toBe(true);
    expect(json.imported.sort()).toEqual(['en', 'es']);
    expect(json.missing).toEqual([]);
    expect(translateWithAI).not.toHaveBeenCalled();
    const stored = await findRow({ api_key: key.key, source_text: 'Se connecter' });
    expect(stored?.t_fr).toBe('Se connecter');
    expect(stored?.t_en).toBe('Sign in');
    expect(stored?.t_es).toBe('Iniciar sesión');
    // Nothing was generated, so nothing is billed.
    expect(stored?.llm_tokens).toBe(0);
  });

  it('migrate_translation keeps what is stored, and overwrites only on demand', async () => {
    const { token, key, row } = await project();
    const kept = await callTool(token, 'migrate_translation', {
      sourceText: 'Bonjour',
      translations: { en: 'Hi there', es: 'Hola' },
    });
    expect(kept.json.created).toBe(false);
    expect(kept.json.kept).toEqual(['en']);
    expect(kept.json.imported).toEqual(['es']);
    expect((await prisma.translations.findUnique({ where: { id: row.id } }))?.t_en).toBe('Hello');

    const forced = await callTool(token, 'migrate_translation', {
      sourceText: 'Bonjour',
      translations: { en: 'Hi there' },
      overwrite: true,
    });
    expect(forced.json.imported).toEqual(['en']);
    expect((await prisma.translations.findUnique({ where: { id: row.id } }))?.t_en).toBe('Hi there');
  });

  it('migrate_translation reports the languages the SDK still has to fill, and moves the stamp', async () => {
    const { token, key } = await project();
    const before = (await prisma.translationsApiKeys.findUnique({ where: { key: key.key } }))!
      .last_translation_updated_at;
    const { json } = await callTool(token, 'migrate_translation', {
      sourceText: 'Se déconnecter',
      translations: { en: 'Sign out', de: 'Abmelden' },
    });
    expect(json.missing).toEqual(['es']);
    // `de` is stored, but the project does not ship it yet.
    expect(json.not_supported).toEqual(['de']);
    expect(json.translation.de).toBe('Abmelden');
    const after = (await prisma.translationsApiKeys.findUnique({ where: { key: key.key } }))!
      .last_translation_updated_at;
    expect(after).not.toBe(before);
  });

  it('migrate_translation refuses a primary value that is not the source text', async () => {
    const { token } = await project();
    const { isError, text } = await callTool(token, 'migrate_translation', {
      sourceText: 'Sign in',
      translations: { fr: 'Se connecter', en: 'Sign in' },
    });
    expect(isError).toBe(true);
    expect(text).toContain('must equal sourceText');
  });

  it('override_translation writes the cell and moves last_translation_updated_at', async () => {
    const { token, key, row } = await project();
    const before = (await prisma.translationsApiKeys.findUnique({ where: { key: key.key } }))!
      .last_translation_updated_at;
    const { json } = await callTool(token, 'override_translation', {
      id: row.id,
      language: 'en',
      value: 'Hi',
    });
    expect(json.translation.en).toBe('Hi');
    const stored = await prisma.translations.findUnique({ where: { id: row.id } });
    expect(stored?.t_en).toBe('Hi');
    const after = (await prisma.translationsApiKeys.findUnique({ where: { key: key.key } }))!
      .last_translation_updated_at;
    expect(after).not.toBe(before);
  });

  it('override_translation cannot reach another project row', async () => {
    const { token } = await project();
    const other = await createApiKey();
    const foreign = await createFrenchRow(other.key, { fr: 'Autre', en: 'Other' });
    const { isError } = await callTool(token, 'override_translation', {
      id: foreign.id,
      language: 'en',
      value: 'X',
    });
    expect(isError).toBe(true);
    expect((await prisma.translations.findUnique({ where: { id: foreign.id } }))?.t_en).toBe('Other');
  });

  it('delete_translation refuses without confirm and the row survives', async () => {
    const { token, row } = await project();
    const { isError, text } = await callTool(token, 'delete_translation', { id: row.id });
    expect(isError).toBe(true);
    expect(text).toMatch(/confirm/);
    expect(await prisma.translations.findUnique({ where: { id: row.id } })).not.toBeNull();
  });

  it('delete_translation deletes with confirm: true', async () => {
    const { token, row } = await project();
    const { json } = await callTool(token, 'delete_translation', { id: row.id, confirm: true });
    expect(json.deleted).toBe(row.id);
    expect(await prisma.translations.findUnique({ where: { id: row.id } })).toBeNull();
  });

  it('translate runs the same flow as POST /translate, in v3, and bills tokens', async () => {
    const { token, key } = await project();
    const { json } = await callTool(token, 'translate', { sourceText: 'Merci' });
    expect(json.translation).toMatchObject({ fr: 'Merci', en: 'EN:Merci', es: 'ES:Merci' });
    expect(translateWithAI).toHaveBeenCalledTimes(1);
    const stored = await prisma.translations.findFirst({ where: { api_key: key.key, source_text: 'Merci' } });
    expect(stored?.llm_tokens).toBeGreaterThan(0);
    // MCP traffic is not an end user
    expect(await prisma.usage.count()).toBe(0);
  });

  it('translate is idempotent and only fills what is missing', async () => {
    const { token } = await project();
    const { json } = await callTool(token, 'translate', { sourceText: 'Bonjour' });
    expect(json.translation).toMatchObject({ fr: 'Bonjour', en: 'Hello', es: 'ES:Bonjour' });
    expect(translateWithAI).toHaveBeenCalledWith(expect.objectContaining({ targetLanguages: ['es'] }));
  });

  it('set_project_languages changes the supported list and freezes the primary once rows exist', async () => {
    const { token, key } = await project();
    const ok = await callTool(token, 'set_project_languages', { supported: ['en', 'de', 'zh-Hans'] });
    expect(ok.json.supported_languages).toEqual(['en', 'de', 'zh-Hans']);
    expect(
      (await prisma.translationsApiKeys.findUnique({ where: { key: key.key } }))?.supported_languages,
    ).toBe('en,de,zh-Hans');
    const frozen = await callTool(token, 'set_project_languages', { supported: ['en'], primary: 'en' });
    expect(frozen.isError).toBe(true);
    expect(frozen.text).toMatch(/cannot be changed/);
  });
});

describe('account tools', () => {
  it('invite_member is owner-only, needs confirm, and returns the invitation to send', async () => {
    const { token, key } = await project();
    const refused = await callTool(token, 'invite_member', { email: 'friend@example.com' });
    expect(refused.isError).toBe(true);
    expect(await prisma.user.findUnique({ where: { email: 'friend@example.com' } })).toBeNull();

    const { json } = await callTool(token, 'invite_member', { email: 'friend@example.com', confirm: true });
    expect(json.invited).toBe('friend@example.com');
    // The instance sends no email: the agent gets the message and the link to pass on.
    expect(json.invitation.email).toBe('friend@example.com');
    expect(json.invitation.url).toMatch(/\/login\?token=/);
    expect(json.invitation.message).toContain(json.invitation.url);
    expect(await prisma.userProjects.count({ where: { translations_api_key: key.key } })).toBe(2);

    // a plain member holds a token but is not the owner
    const member = await createUser();
    await linkUserToProject(member.email, key.key);
    const memberToken = await mintToken(member.email, key.key);
    const denied = await callTool(memberToken, 'invite_member', { email: 'x@example.com', confirm: true });
    expect(denied.isError).toBe(true);
    expect(denied.text).toMatch(/owner/);
  });

  it('remove_member removes a member with confirm', async () => {
    const { token, key } = await project();
    const member = await createUser();
    await linkUserToProject(member.email, key.key);
    const { json } = await callTool(token, 'remove_member', { email: member.email, confirm: true });
    expect(json.removed).toBe(member.email);
    expect(await prisma.userProjects.count({ where: { translations_api_key: key.key } })).toBe(1);
  });

  it('create_project is for instance admins, and is live at once', async () => {
    const { token, user } = await project();
    const denied = await callTool(token, 'create_project', { app_name: 'Second app' });
    expect(denied.isError).toBe(true);
    expect(denied.text).toMatch(/admin/);

    await prisma.user.update({ where: { email: user.email }, data: { is_admin: true } });
    await prisma.password.create({ data: { email: user.email, password: 'hashed' } });
    const { json } = await callTool(token, 'create_project', { app_name: 'Second app' });
    expect(json.status).toBe('active');
    expect(json.project.activated).toBe(true);
    expect(json.invitation).toBeNull(); // the admin already signs in
    const row = await prisma.translationsApiKeys.findUnique({ where: { key: json.project.key } });
    expect(row?.email).toBe(user.email);
    expect(
      await prisma.userProjects.count({ where: { email: user.email, translations_api_key: row!.key } }),
    ).toBe(1);
  });

  it('create_project for someone else hands back their invitation', async () => {
    const { token, user } = await project();
    await prisma.user.update({ where: { email: user.email }, data: { is_admin: true } });
    const { json } = await callTool(token, 'create_project', {
      app_name: 'Customer app',
      owner_email: 'customer@example.com',
    });
    expect(json.status).toBe('active');
    expect(json.invitation.email).toBe('customer@example.com');
    expect(json.invitation.url).toMatch(/\/login\?token=/);
    const row = await prisma.translationsApiKeys.findUnique({ where: { key: json.project.key } });
    expect(row?.email).toBe('customer@example.com');
  });

  it('create_project refuses the second project of an unlicensed instance, as the API does', async () => {
    const { token, user } = await project();
    await prisma.user.update({ where: { email: user.email }, data: { is_admin: true } });
    // A developer's own `.env` reaches the test process, and so does whatever the settings
    // file holds: the instance under test must be plainly unlicensed.
    vi.stubEnv('LICENSE_KEY', '');
    rmSync(settingsPath(), { force: true });
    resetSettingsCache();
    licenseGate.enforced = true;
    try {
      const refused = await callTool(token, 'create_project', { app_name: 'Second app' });
      expect(refused.isError).toBe(true);
      expect(refused.text).toBe(
        'The free edition runs one project. Add a licence at https://app.test.i18n-keyless.com/settings to create more — https://i18n-keyless.com/self-hosted',
      );
      expect(await prisma.translationsApiKeys.count()).toBe(1);
    } finally {
      licenseGate.enforced = false;
      vi.unstubAllEnvs();
      resetSettingsCache();
    }
  });
});
