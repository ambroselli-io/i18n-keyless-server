import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Home from '@app/pages/Home';
import useUser from '@app/zustand/user';
import { renderRoute, currentPath } from '@app/__tests__/helpers/render';
import { mockRoute, requestsFor } from '@app/__tests__/helpers/http';

/**
 * The front door: a fresh instance asks for its admin account, an installed one sends the
 * visitor to the dashboard or to the login form.
 */
describe('Home', () => {
  it('asks a fresh instance for its first, admin account', async () => {
    mockRoute('GET', '/instance', { ok: true, data: { needs_setup: true, version: '1.0.0' } });
    await renderRoute(<Home />, { url: '/' });

    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/welcome/i));
    expect(screen.getByText(/it is the admin account/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /create the admin account/i })).toBeEnabled();
  });

  it('creates the admin account, signs in, and goes on to the instance settings', async () => {
    mockRoute('GET', '/instance', { ok: true, data: { needs_setup: true, version: '1.0.0' } });
    mockRoute('POST', '/user/setup', {
      ok: true,
      data: { user: { email: 'admin@example.com', is_admin: true } },
    });
    await renderRoute(<Home />, { url: '/' });
    await screen.findByRole('button', { name: /create the admin account/i });

    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^email$/i), 'admin@example.com');
    await user.type(screen.getByLabelText(/^password$/i), 'correct horse');
    await user.click(screen.getByRole('button', { name: /create the admin account/i }));

    await waitFor(() => expect(requestsFor('POST', '/user/setup')).toHaveLength(1));
    expect(requestsFor('POST', '/user/setup')[0].body).toEqual({
      email: 'admin@example.com',
      password: 'correct horse',
    });
    await waitFor(() => expect(currentPath()).toBe('/settings'));
    expect(useUser.getState().user?.email).toBe('admin@example.com');
  });

  it('shows the API error and keeps the form when setup is refused', async () => {
    mockRoute('GET', '/instance', { ok: true, data: { needs_setup: true, version: '1.0.0' } });
    mockRoute('POST', '/user/setup', { ok: false, error: 'This instance is already set up' }, 400);
    await renderRoute(<Home />, { url: '/' });
    await screen.findByRole('button', { name: /create the admin account/i });

    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^email$/i), 'admin@example.com');
    await user.type(screen.getByLabelText(/^password$/i), 'correct horse');
    await user.click(screen.getByRole('button', { name: /create the admin account/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('This instance is already set up');
    expect(screen.getByRole('button', { name: /create the admin account/i })).toBeEnabled();
    expect(currentPath()).toBe('/');
  });

  it('sends a signed-out visitor of an installed instance to the login form', async () => {
    mockRoute('GET', '/instance', { ok: true, data: { needs_setup: false, version: '1.0.0' } });
    await renderRoute(<Home />, { url: '/' });

    await waitFor(() => expect(currentPath()).toBe('/login'));
  });

  it('sends a signed-in visitor to the dashboard', async () => {
    useUser.setState({ user: { email: 'dev@example.com' } });
    mockRoute('GET', '/instance', {
      ok: true,
      data: { needs_setup: false, version: '1.0.0', licensed: true, ai_configured: true },
    });
    await renderRoute(<Home />, { url: '/' });

    await waitFor(() => expect(currentPath()).toBe('/dashboard'));
  });

  it('sends an admin of an unlicensed but working instance straight to the dashboard', async () => {
    useUser.setState({ user: { email: 'admin@example.com', is_admin: true } });
    mockRoute('GET', '/instance', {
      ok: true,
      data: { needs_setup: false, version: '1.0.0', licensed: false, ai_configured: true },
    });
    await renderRoute(<Home />, { url: '/' });

    await waitFor(() => expect(currentPath()).toBe('/dashboard'));
  });

  it('sends an admin back to the settings while the instance cannot translate', async () => {
    useUser.setState({ user: { email: 'admin@example.com', is_admin: true } });
    mockRoute('GET', '/instance', {
      ok: true,
      data: { needs_setup: false, version: '1.0.0', licensed: false, ai_configured: false },
    });
    await renderRoute(<Home />, { url: '/' });

    await waitFor(() => expect(currentPath()).toBe('/settings'));
  });

  it('sends a member to the dashboard even then: the settings are not theirs to fix', async () => {
    useUser.setState({ user: { email: 'dev@example.com', is_admin: false } });
    mockRoute('GET', '/instance', {
      ok: true,
      data: { needs_setup: false, version: '1.0.0', licensed: false, ai_configured: false },
    });
    await renderRoute(<Home />, { url: '/' });

    await waitFor(() => expect(currentPath()).toBe('/dashboard'));
  });

  it('says so when the API cannot be reached', async () => {
    mockRoute('GET', '/instance', { ok: false, error: 'Database unavailable' }, 500);
    await renderRoute(<Home />, { url: '/' });

    expect(await screen.findByRole('alert')).toHaveTextContent('Database unavailable');
  });
});
