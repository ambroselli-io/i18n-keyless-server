import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import OAuthConsent from '@app/pages/OAuthConsent';
import useUser from '@app/zustand/user';
import { renderRoute } from '@app/__tests__/helpers/render';
import { mockRoute, requestsFor } from '@app/__tests__/helpers/http';

/**
 * The consent screen ends in a full-page navigation: to Stripe, or back to the agent's
 * redirect URI. jsdom refuses a real navigation, so `window.location` is replaced with a
 * plain object and the tests assert on the href the screen assigned.
 */
function captureNavigation() {
  const location = { href: '' } as Location;
  Object.defineProperty(window, 'location', { value: location, writable: true, configurable: true });
  return location;
}

const REQUEST = {
  ok: true,
  data: {
    client_name: 'Claude Code',
    scopes: ['i18n:read', 'i18n:write'],
    expires_at: '2099-01-01T00:00:00.000Z',
  },
};

async function showConsent(requestId: string | null = 'req-1') {
  const url = requestId ? `/oauth/consent?request_id=${requestId}` : '/oauth/consent';
  return await renderRoute(<OAuthConsent />, { url, pattern: '/oauth/consent' });
}

beforeEach(() => {
  mockRoute('GET', '/oauth/request/req-1', REQUEST);
  // a visitor with no cookie
  mockRoute('GET', '/user/me', { ok: false, error: 'Unauthorized' }, 401);
});

describe('OAuthConsent — the request', () => {
  it('tells the user when the request is unknown or expired', async () => {
    mockRoute('GET', '/oauth/request/gone', { ok: false, error: 'Request not found or expired' }, 404);

    await showConsent('gone');

    expect(await screen.findByRole('alert')).toHaveTextContent(/expired or does not exist/);
  });

  it('tells the user the same when there is no request id at all', async () => {
    await showConsent(null);

    expect(await screen.findByRole('alert')).toHaveTextContent(/expired or does not exist/);
    expect(requestsFor('GET', '/oauth/request/req-1')).toHaveLength(0);
  });

  it('names the client and spells out each scope in plain words', async () => {
    await showConsent();

    expect(await screen.findByText('Claude Code')).toBeInTheDocument();
    expect(screen.getByText('Read your translations and project settings')).toBeInTheDocument();
    expect(screen.getByText(/Add, fix and delete translations/)).toBeInTheDocument();
    // not requested, so not shown
    expect(screen.queryByText(/Create projects and manage team members/)).not.toBeInTheDocument();
  });
});

describe('OAuthConsent — signed out', () => {
  it('offers the sign-in form right here, and no way to buy anything', async () => {
    await showConsent();

    await screen.findByText('Claude Code');
    expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument();
    expect(screen.queryByLabelText(/^app name$/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^plan$/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/free trial|pay/i)).not.toBeInTheDocument();
  });

  it('lets an existing user sign in and then pick a project', async () => {
    mockRoute('POST', '/user/connexion', { ok: true, data: { user: { email: 'dev@example.com' } } });
    mockRoute('GET', '/project/', {
      ok: true,
      data: { projects: [{ key: 'key-alpha', app_name: 'Alpha' }] },
    });
    const user = userEvent.setup();
    await showConsent();

    await screen.findByText('Claude Code');
    await user.type(screen.getByLabelText(/^email$/i), 'dev@example.com');
    await user.type(screen.getByLabelText(/^password$/i), 'hunter2');
    await user.click(screen.getByRole('button', { name: /sign in/i }));

    await waitFor(() => expect(requestsFor('POST', '/user/connexion')).toHaveLength(1));
    expect(requestsFor('POST', '/user/connexion')[0].body).toEqual({
      email: 'dev@example.com',
      passwordUser: 'hunter2',
      newUserToken: null,
    });
    expect(await screen.findByRole('radio', { name: 'Alpha' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
  });

  it('reports a failed sign-in', async () => {
    mockRoute('POST', '/user/connexion', { ok: false, error: 'Wrong password' }, 400);
    const user = userEvent.setup();
    await showConsent();

    await screen.findByText('Claude Code');
    await user.type(screen.getByLabelText(/^email$/i), 'dev@example.com');
    await user.type(screen.getByLabelText(/^password$/i), 'nope');
    await user.click(screen.getByRole('button', { name: /sign in/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong password');
    expect(screen.getByRole('button', { name: /sign in/i })).toBeEnabled();
  });

  it('recovers the session from the cookie when the store is empty', async () => {
    // A fresh browser profile that holds a valid cookie: the page asks the API who it is
    // rather than showing the login form.
    mockRoute('GET', '/user/me', { ok: true, data: { user: { email: 'back@example.com' } } });
    mockRoute('GET', '/project/', {
      ok: true,
      data: { projects: [{ key: 'k1', app_name: 'MCP E2E App' }] },
    });

    await showConsent();

    await screen.findByText('MCP E2E App');
    expect(screen.queryByRole('button', { name: /sign in/i })).not.toBeInTheDocument();
    expect(useUser.getState().user?.email).toBe('back@example.com');
  });
});

describe('OAuthConsent — signed in', () => {
  beforeEach(() => {
    useUser.setState({ user: { email: 'dev@example.com' } as never });
  });

  it('lists the projects and approves the one picked', async () => {
    const location = captureNavigation();
    mockRoute('GET', '/project/', {
      ok: true,
      data: {
        projects: [
          { key: 'key-alpha', app_name: 'Alpha' },
          { key: 'key-beta', app_name: 'Beta' },
        ],
      },
    });
    mockRoute('POST', '/oauth/consent', {
      ok: true,
      data: { redirect_url: 'http://localhost:1234/cb?code=x' },
    });
    const user = userEvent.setup();
    await showConsent();

    const beta = await screen.findByRole('radio', { name: 'Beta' });
    // two projects: nothing is picked for the user
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    await user.click(beta);
    await user.click(screen.getByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(requestsFor('POST', '/oauth/consent')).toHaveLength(1));
    expect(requestsFor('POST', '/oauth/consent')[0].body).toEqual({
      request_id: 'req-1',
      api_key: 'key-beta',
      approve: true,
    });
    await waitFor(() => expect(location.href).toBe('http://localhost:1234/cb?code=x'));
  });

  it('preselects the project when there is only one', async () => {
    mockRoute('GET', '/project/', {
      ok: true,
      data: { projects: [{ key: 'key-alpha', app_name: 'Alpha' }] },
    });
    await showConsent();

    expect(await screen.findByRole('radio', { name: 'Alpha' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
  });

  it('denies and follows the error redirect', async () => {
    const location = captureNavigation();
    mockRoute('GET', '/project/', {
      ok: true,
      data: { projects: [{ key: 'key-alpha', app_name: 'Alpha' }] },
    });
    mockRoute('POST', '/oauth/consent', {
      ok: true,
      data: { redirect_url: 'http://localhost:1234/cb?error=access_denied' },
    });
    const user = userEvent.setup();
    await showConsent();

    await screen.findByRole('radio', { name: 'Alpha' });
    await user.click(screen.getByRole('button', { name: 'Deny' }));

    await waitFor(() => expect(requestsFor('POST', '/oauth/consent')).toHaveLength(1));
    expect(requestsFor('POST', '/oauth/consent')[0].body).toEqual({
      request_id: 'req-1',
      api_key: 'key-alpha',
      approve: false,
    });
    await waitFor(() => expect(location.href).toBe('http://localhost:1234/cb?error=access_denied'));
  });

  it('shows the API error when the consent is refused', async () => {
    const location = captureNavigation();
    mockRoute('GET', '/project/', {
      ok: true,
      data: { projects: [{ key: 'key-alpha', app_name: 'Alpha' }] },
    });
    mockRoute('POST', '/oauth/consent', { ok: false, error: 'Project not found' }, 400);
    const user = userEvent.setup();
    await showConsent();

    await screen.findByRole('radio', { name: 'Alpha' });
    await user.click(screen.getByRole('button', { name: 'Approve' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Project not found');
    expect(location.href).toBe('');
  });

  it('tells a user with no project to get one first', async () => {
    const location = captureNavigation();
    mockRoute('GET', '/project/', { ok: true, data: { projects: [] } });
    await showConsent();

    expect(await screen.findByRole('alert')).toHaveTextContent(/ask an admin of this instance/i);
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(location.href).toBe('');
  });
});
