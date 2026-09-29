import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * What a self-hosted instance tells the maintainer (`service/telemetry.ts`): the install
 * id, the metadata, and the product-update email only when an admin gave one. The boot
 * ping goes from the image only and stops with TELEMETRY=off; the email does not.
 */
import { bootPing, databaseKind, installId, installMethod, pingPayload } from '~/service/telemetry';
import { dataDir, resetSettingsCache, saveSettings, settingsPath } from '~/service/instance-settings';

const fetchMock = vi.fn();
const idPath = () => resolve(dataDir(), '.install-id');

beforeEach(() => {
  rmSync(settingsPath(), { force: true });
  rmSync(idPath(), { force: true });
  resetSettingsCache();
  vi.stubEnv('TELEMETRY', '');
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('installMethod', () => {
  const none = () => false;
  it('tells ONCE, Kubernetes, Podman and Docker apart, as far as a container can', () => {
    expect(installMethod({ SECRET_KEY_BASE: 'x', VAPID_PUBLIC_KEY: 'y' }, none)).toBe('once');
    // SECRET_KEY_BASE alone is any Rails-minded operator, not ONCE
    expect(installMethod({ SECRET_KEY_BASE: 'x' }, none)).toBe('other');
    expect(installMethod({ KUBERNETES_SERVICE_HOST: '10.0.0.1' }, none)).toBe('kubernetes');
    expect(installMethod({}, (path) => path === '/run/.containerenv')).toBe('podman');
    expect(installMethod({}, (path) => path === '/.dockerenv')).toBe('docker');
    expect(installMethod({}, none)).toBe('other');
  });
});

describe('databaseKind', () => {
  it('names the kind, never the URL', () => {
    expect(databaseKind('file:/storage/i18n-keyless.db')).toBe('sqlite');
    expect(databaseKind('postgresql://user:secret@db/x')).toBe('postgres');
    expect(databaseKind('')).toBe('other');
  });
});

describe('installId', () => {
  it('is made once and kept on the volume', () => {
    const id = installId();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(existsSync(idPath())).toBe(true);
    expect(installId()).toBe(id);
    expect(readFileSync(idPath(), 'utf8')).toBe(id);
  });
});

describe('pingPayload', () => {
  it('carries the metadata and no secret', () => {
    const payload = pingPayload();
    expect(payload).toMatchObject({ install_id: installId(), email: null, arch: process.arch });
    expect(payload.ai_provider).toBe('mistral');
    expect(JSON.stringify(payload)).not.toContain('test-mistral-key');
  });

  it('carries the update email once an admin gave one', () => {
    saveSettings({ updates_email: 'ops@example.com' });
    expect(pingPayload().email).toBe('ops@example.com');
  });

  it('with TELEMETRY=off: the install id, the version and the email only', () => {
    vi.stubEnv('TELEMETRY', 'off');
    saveSettings({ updates_email: 'ops@example.com' });
    expect(Object.keys(pingPayload()).sort()).toEqual(['email', 'install_id', 'version']);
  });
});

describe('bootPing', () => {
  it('sends nothing outside the image (a dev checkout, the tests)', () => {
    bootPing();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
