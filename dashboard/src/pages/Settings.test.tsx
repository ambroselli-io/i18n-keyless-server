import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Settings from '@app/pages/Settings';
import useUser from '@app/zustand/user';
import { renderRoute } from '@app/__tests__/helpers/render';
import { mockRoute, requestsFor } from '@app/__tests__/helpers/http';
import type { InstanceSettingsView } from '@api/src/types/instance';

/**
 * The instance settings screen: where a ONCE install gets its licence and its AI key,
 * since ONCE boots the image before anyone can configure it. What is pinned: the API's
 * verdicts are shown as they are, a value the environment owns is read-only, a key can be
 * tested before it is saved, and the public URL is offered from the request.
 */

const DEFAULT_MODELS = {
  mistral: 'mistral-small-latest',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-haiku-4-5-20251001',
  google: 'gemini-2.0-flash',
  'openai-compatible': 'llama3.1',
} as const;

function aView(
  patch: {
    license?: Partial<InstanceSettingsView['license']>;
    ai?: Partial<InstanceSettingsView['ai']>;
    app_url?: Partial<InstanceSettingsView['app_url']>;
    alerts?: Partial<InstanceSettingsView['alerts']>;
    updates?: Partial<InstanceSettingsView['updates']>;
  } = {},
): InstanceSettingsView {
  return {
    license: {
      status: 'missing',
      error: 'No licence key',
      email: null,
      id: null,
      preview: null,
      source: 'none',
      ...patch.license,
    },
    ai: {
      provider: 'mistral',
      model: 'mistral-small-latest',
      default_model: 'mistral-small-latest',
      providers: ['mistral', 'openai', 'anthropic', 'google', 'openai-compatible'],
      default_models: DEFAULT_MODELS,
      key_preview: null,
      base_url: null,
      configured: false,
      refusal: null,
      sources: { provider: 'none', model: 'none', api_key: 'none', base_url: 'none' },
      ...patch.ai,
    },
    alerts: { webhook_preview: null, source: 'none', ...patch.alerts },
    updates: { email: null, status: 'none', ...patch.updates },
    app_url: {
      value: null,
      effective: 'http://localhost:1800',
      suggested: 'https://i18n.example.com',
      source: 'none',
      ...patch.app_url,
    },
  };
}

const licensed = (): InstanceSettingsView['license'] => ({
  status: 'ok',
  error: null,
  email: 'buyer@example.com',
  id: 'lic_1',
  preview: 'ik1.…abcd',
  source: 'file',
});

function section(name: RegExp) {
  return screen.getByRole('form', { name });
}

beforeEach(() => {
  useUser.setState({ user: { email: 'admin@example.com', is_admin: true } });
});

describe('Settings', () => {
  it('is for admins: a member is told whom to ask, and nothing is fetched', async () => {
    useUser.setState({ user: { email: 'member@example.com', is_admin: false } });
    await renderRoute(<Settings />, { url: '/settings' });
    expect(screen.getByRole('alert')).toHaveTextContent(/only an admin/i);
    expect(requestsFor('GET', '/instance/settings')).toHaveLength(0);
  });

  it('shows what is still missing on a fresh instance', async () => {
    mockRoute('GET', '/instance/settings', { ok: true, data: aView() });
    await renderRoute(<Settings />, { url: '/settings' });

    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(/finish setting up/i);
    expect(screen.getByText('No API key yet')).toBeInTheDocument();
    // No licence is not a fault: it says donations are optional.
    expect(screen.getByText('Free edition')).toBeInTheDocument();
    expect(within(section(/^licence$/i)).getByText(/fully free/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^licence key$/i)).toBeEnabled();
  });

  it('is ready on the AI key alone: the licence buys projects, not translations', async () => {
    mockRoute('GET', '/instance/settings', {
      ok: true,
      data: aView({ ai: { configured: true, key_preview: 'sk-1…wxyz' } }),
    });
    await renderRoute(<Settings />, { url: '/settings' });

    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Instance settings');
    expect(screen.getByText('Free edition')).toBeInTheDocument();
  });

  it('shows what the provider said when it refused the last translation', async () => {
    mockRoute('GET', '/instance/settings', {
      ok: true,
      data: aView({
        ai: {
          configured: true,
          provider: 'openai',
          refusal: { message: 'You have no credits remaining.', at: '2026-09-28T17:30:28.000Z' },
        },
      }),
    });
    await renderRoute(<Settings />, { url: '/settings' });

    const ai = await screen.findByRole('form', { name: /AI provider/i });
    expect(within(ai).getByText('Refused by the provider')).toBeInTheDocument();
    expect(within(ai).getByRole('alert')).toHaveTextContent('You have no credits remaining.');
  });

  it('sends a test alert to the URL as typed, then saves it', async () => {
    mockRoute('GET', '/instance/settings', { ok: true, data: aView({ ai: { configured: true } }) });
    mockRoute('POST', '/instance/settings/alert-check', { ok: true, data: { sent: true } });
    mockRoute('PUT', '/instance/settings', {
      ok: true,
      data: aView({ ai: { configured: true }, alerts: { webhook_preview: 'ntfy.sh/…opic', source: 'file' } }),
    });
    await renderRoute(<Settings />, { url: '/settings' });

    const alerts = await screen.findByRole('form', { name: /Alerts/i });
    expect(within(alerts).getByText('Off')).toBeInTheDocument();
    await userEvent.type(within(alerts).getByLabelText('Webhook URL'), 'https://ntfy.sh/my-topic');
    await userEvent.click(within(alerts).getByRole('button', { name: 'Send a test alert' }));
    expect(await within(alerts).findByText(/Sent\./)).toBeInTheDocument();
    expect(requestsFor('POST', '/instance/settings/alert-check')[0].body).toEqual({
      alert_webhook_url: 'https://ntfy.sh/my-topic',
    });

    await userEvent.click(within(alerts).getByRole('button', { name: 'Save the alerts' }));
    await waitFor(() => expect(within(alerts).getByText('On')).toBeInTheDocument());
    expect(requestsFor('PUT', '/instance/settings')[0].body).toEqual({
      alert_webhook_url: 'https://ntfy.sh/my-topic',
    });
  });

  it('subscribes an email to the product updates, then says a confirmation link is on its way', async () => {
    mockRoute('GET', '/instance/settings', { ok: true, data: aView({ ai: { configured: true } }) });
    mockRoute('POST', '/instance/updates', {
      ok: true,
      data: aView({ ai: { configured: true }, updates: { email: 'ops@example.com', status: 'pending' } }),
    });
    await renderRoute(<Settings />, { url: '/settings' });

    const updates = await screen.findByRole('region', { name: 'Product updates' });
    expect(within(updates).getByText(/security updates or bug fixes/)).toBeInTheDocument();
    await userEvent.type(within(updates).getByLabelText('Email'), 'ops@example.com');
    await userEvent.click(within(updates).getByRole('button', { name: 'Subscribe' }));

    expect(await within(updates).findByText('Waiting for your confirmation')).toBeInTheDocument();
    expect(within(updates).getByRole('status')).toHaveTextContent('confirmation link to ops@example.com');
    expect(requestsFor('POST', '/instance/updates')[0].body).toEqual({ email: 'ops@example.com' });
  });

  it('unsubscribes a confirmed address, and shows why a subscription failed', async () => {
    mockRoute('GET', '/instance/settings', {
      ok: true,
      data: aView({ ai: { configured: true }, updates: { email: 'ops@example.com', status: 'confirmed' } }),
    });
    mockRoute('DELETE', '/instance/updates', { ok: true, data: aView({ ai: { configured: true } }) });
    mockRoute(
      'POST',
      '/instance/updates',
      { ok: false, data: null, error: 'The confirmation email could not be sent: HTTP 429' },
      502,
    );
    await renderRoute(<Settings />, { url: '/settings' });

    const updates = await screen.findByRole('region', { name: 'Product updates' });
    expect(within(updates).getByRole('status')).toHaveTextContent('Subscribed as ops@example.com');
    await userEvent.click(within(updates).getByRole('button', { name: 'Unsubscribe' }));
    expect(await within(updates).findByText('Off')).toBeInTheDocument();

    await userEvent.type(within(updates).getByLabelText('Email'), 'ops@example.com');
    await userEvent.click(within(updates).getByRole('button', { name: 'Subscribe' }));
    expect(await within(updates).findByRole('alert')).toHaveTextContent('HTTP 429');
  });

  it('says the instance is ready, and where the projects are, once it is', async () => {
    mockRoute('GET', '/instance/settings', {
      ok: true,
      data: aView({
        license: licensed(),
        ai: { configured: true, key_preview: 'sk-1…wxyz' },
        app_url: { value: 'https://i18n.example.com', effective: 'https://i18n.example.com', source: 'file' },
      }),
    });
    await renderRoute(<Settings />, { url: '/settings' });

    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Instance settings');
    expect(screen.getByRole('link', { name: /go to your projects/i })).toHaveAttribute('href', '/dashboard');
    expect(screen.getByText('Licensed to buyer@example.com')).toBeInTheDocument();
    expect(screen.getByText('mistral / mistral-small-latest')).toBeInTheDocument();
  });

  it('saves the licence and shows the API’s verdict', async () => {
    mockRoute('GET', '/instance/settings', { ok: true, data: aView() });
    mockRoute('PUT', '/instance/settings', { ok: true, data: aView({ license: licensed() }) });
    await renderRoute(<Settings />, { url: '/settings' });
    await screen.findByLabelText(/^licence key$/i);

    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^licence key$/i), 'ik1.payload.signature');
    await user.click(screen.getByRole('button', { name: /save the licence/i }));

    await waitFor(() => expect(requestsFor('PUT', '/instance/settings')).toHaveLength(1));
    expect(requestsFor('PUT', '/instance/settings')[0].body).toEqual({
      license_key: 'ik1.payload.signature',
    });
    expect(await screen.findByText('Licensed to buyer@example.com')).toBeInTheDocument();
    expect(within(section(/^licence$/i)).getByRole('status')).toHaveTextContent(/saved/i);
    // The field empties: the key is on the server now, and the preview says which one.
    expect(screen.getByLabelText(/^licence key$/i)).toHaveValue('');
    expect(screen.getByLabelText(/^licence key$/i)).toHaveAttribute(
      'placeholder',
      expect.stringContaining('ik1.…abcd'),
    );
  });

  it('keeps a refused licence in the field, with the reason', async () => {
    mockRoute('GET', '/instance/settings', { ok: true, data: aView() });
    mockRoute(
      'PUT',
      '/instance/settings',
      { ok: false, error: 'Invalid licence signature. The licence starts with "ik1."' },
      400,
    );
    await renderRoute(<Settings />, { url: '/settings' });
    await screen.findByLabelText(/^licence key$/i);

    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^licence key$/i), 'ik1.nope.nope');
    await user.click(screen.getByRole('button', { name: /save the licence/i }));

    expect(await within(section(/^licence$/i)).findByRole('alert')).toHaveTextContent(
      'Invalid licence signature',
    );
    expect(screen.getByLabelText(/^licence key$/i)).toHaveValue('ik1.nope.nope');
    expect(screen.getByText('Free edition')).toBeInTheDocument();
  });

  it('shows a value the environment owns read-only, and says where to change it', async () => {
    mockRoute('GET', '/instance/settings', {
      ok: true,
      data: aView({
        license: { ...licensed(), source: 'env' },
        ai: {
          configured: true,
          key_preview: 'sk-1…wxyz',
          sources: { provider: 'env', model: 'env', api_key: 'env', base_url: 'env' },
        },
      }),
    });
    await renderRoute(<Settings />, { url: '/settings' });

    expect(await screen.findByLabelText(/^licence key$/i)).toBeDisabled();
    expect(screen.queryByRole('button', { name: /save the licence/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save the ai settings/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /test the key/i })).not.toBeInTheDocument();
    expect(screen.getAllByText(/set by the environment/i).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('LICENSE_KEY')).toBeInTheDocument();
    // The URL is not from the environment: it still has its form.
    expect(screen.getByRole('button', { name: /save the url/i })).toBeInTheDocument();
  });

  it('tests the key as typed before saving, then saves provider, model, base URL and key', async () => {
    mockRoute('GET', '/instance/settings', { ok: true, data: aView() });
    mockRoute('POST', '/instance/settings/ai-check', {
      ok: true,
      data: { model_id: 'llama3.1', reply: 'Bonjour' },
    });
    mockRoute('PUT', '/instance/settings', {
      ok: true,
      data: aView({
        ai: {
          provider: 'openai-compatible',
          model: 'llama3.1',
          base_url: 'http://ollama:11434/v1',
          configured: true,
          sources: { provider: 'file', model: 'none', api_key: 'none', base_url: 'file' },
        },
      }),
    });
    await renderRoute(<Settings />, { url: '/settings' });
    await screen.findByLabelText(/^provider$/i);

    const user = userEvent.setup();
    // No base URL field for a hosted provider; it appears for an OpenAI-compatible server.
    expect(screen.queryByLabelText(/^base url$/i)).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText(/^provider$/i), 'openai-compatible');
    expect(screen.getByLabelText(/^model$/i)).toHaveAttribute('placeholder', 'llama3.1 (the default)');
    await user.type(screen.getByLabelText(/^base url$/i), 'http://ollama:11434/v1');

    await user.click(screen.getByRole('button', { name: /test the key/i }));
    await waitFor(() => expect(requestsFor('POST', '/instance/settings/ai-check')).toHaveLength(1));
    expect(requestsFor('POST', '/instance/settings/ai-check')[0].body).toEqual({
      ai_provider: 'openai-compatible',
      ai_model: '',
      ai_base_url: 'http://ollama:11434/v1',
    });
    expect(await screen.findByText(/it works: llama3\.1 answered: “Bonjour”/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /save the ai settings/i }));
    await waitFor(() => expect(requestsFor('PUT', '/instance/settings')).toHaveLength(1));
    // An empty key is not sent: it would mean "clear it", and "keep it" is what an empty field means.
    expect(requestsFor('PUT', '/instance/settings')[0].body).toEqual({
      ai_provider: 'openai-compatible',
      ai_model: '',
      ai_base_url: 'http://ollama:11434/v1',
    });
    expect(await screen.findByText('openai-compatible / llama3.1')).toBeInTheDocument();
  });

  it('sends the key when one is typed', async () => {
    mockRoute('GET', '/instance/settings', { ok: true, data: aView() });
    mockRoute('PUT', '/instance/settings', {
      ok: true,
      data: aView({ ai: { configured: true, key_preview: 'sk-m…1234' } }),
    });
    await renderRoute(<Settings />, { url: '/settings' });
    await screen.findByLabelText(/^api key$/i);

    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^api key$/i), 'sk-mistral-1234');
    await user.click(screen.getByRole('button', { name: /save the ai settings/i }));

    await waitFor(() => expect(requestsFor('PUT', '/instance/settings')).toHaveLength(1));
    expect(requestsFor('PUT', '/instance/settings')[0].body).toMatchObject({ ai_api_key: 'sk-mistral-1234' });
    expect(await screen.findByLabelText(/^api key$/i)).toHaveAttribute(
      'placeholder',
      expect.stringContaining('sk-m…1234'),
    );
  });

  it('reports a provider that refuses the key', async () => {
    mockRoute('GET', '/instance/settings', { ok: true, data: aView() });
    mockRoute('POST', '/instance/settings/ai-check', { ok: false, error: 'The provider refused: 401' }, 400);
    await renderRoute(<Settings />, { url: '/settings' });
    await screen.findByLabelText(/^api key$/i);

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /test the key/i }));
    expect(await within(section(/^ai provider$/i)).findByRole('alert')).toHaveTextContent(
      'The provider refused: 401',
    );
  });

  it('offers the URL the dashboard is reached on, and saves the one typed', async () => {
    mockRoute('GET', '/instance/settings', { ok: true, data: aView() });
    mockRoute('PUT', '/instance/settings', {
      ok: true,
      data: aView({
        app_url: { value: 'https://i18n.example.com', effective: 'https://i18n.example.com', source: 'file' },
      }),
    });
    await renderRoute(<Settings />, { url: '/settings' });

    expect(await screen.findByLabelText(/^url$/i)).toHaveValue('https://i18n.example.com');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /save the url/i }));

    await waitFor(() => expect(requestsFor('PUT', '/instance/settings')).toHaveLength(1));
    expect(requestsFor('PUT', '/instance/settings')[0].body).toEqual({ app_url: 'https://i18n.example.com' });
    expect(await screen.findByText('https://i18n.example.com', { selector: 'span' })).toBeInTheDocument();
  });

  it('keeps the URL panel to one line when the instance is on the address the admin is on', async () => {
    // jsdom's location is http://localhost:3000, the origin the test "opens" the dashboard on.
    const here = window.location.origin;
    mockRoute('GET', '/instance/settings', {
      ok: true,
      data: aView({ app_url: { value: here, effective: here, suggested: here, source: 'file' } }),
    });
    await renderRoute(<Settings />, { url: '/settings' });

    await screen.findByText(here, { selector: 'span' });
    expect(screen.getByText(/learnt from your first sign-in/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^url$/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save the url/i })).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^change$/i }));
    expect(screen.getByLabelText(/^url$/i)).toHaveValue(here);
    expect(screen.getByRole('button', { name: /save the url/i })).toBeInTheDocument();
  });

  it('opens the URL panel with a warning when the saved address is not the one the admin is on', async () => {
    mockRoute('GET', '/instance/settings', {
      ok: true,
      data: aView({
        app_url: { value: 'https://old.example.com', effective: 'https://old.example.com', source: 'file' },
      }),
    });
    await renderRoute(<Settings />, { url: '/settings' });

    const warning = await screen.findByRole('alert');
    expect(warning).toHaveTextContent(`You opened this dashboard on ${window.location.origin}`);
    expect(warning).toHaveTextContent('thinks it lives at https://old.example.com');
    // Pre-filled with where the admin actually is: one click fixes it.
    expect(screen.getByLabelText(/^url$/i)).toHaveValue(window.location.origin);
  });

  it('shows the API error when the settings cannot be loaded', async () => {
    mockRoute('GET', '/instance/settings', { ok: false, error: 'Admins only' }, 403);
    await renderRoute(<Settings />, { url: '/settings' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Admins only');
  });
});
