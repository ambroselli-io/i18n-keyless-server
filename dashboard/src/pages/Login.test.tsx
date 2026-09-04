import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Login from '@app/pages/Login';
import useUser from '@app/zustand/user';
import { renderRoute, currentPath } from '@app/__tests__/helpers/render';
import { mockRoute, requestsFor, deferred } from '@app/__tests__/helpers/http';

async function signIn(email = 'dev@example.com', password = 'hunter2') {
  const user = userEvent.setup();
  const emailField = screen.getByLabelText(/^email$/i);
  const passwordField = screen.getByLabelText(/password/i);
  // Clear before typing. `type` appends, and both fields prefill from `VITE_*`, so a
  // non-empty field would give "<prefill><typed>" — an invalid address that `required`
  // and `type="email"` then silently refuse to submit. vitest.config.ts blanks those
  // variables; this makes the helper correct even if that ever stops being true.
  await user.clear(emailField);
  await user.clear(passwordField);
  await user.type(emailField, email);
  await user.type(passwordField, password);
  await user.click(screen.getByRole('button', { name: /sign in/i }));
  return user;
}

describe('Login screen', () => {
  it('shows the sign-in form', async () => {
    await renderRoute(<Login />, { url: '/login' });

    expect(screen.getByRole('heading', { name: 'i18n-keyless' })).toBeInTheDocument();
    expect(screen.getByLabelText(/^email$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^password$/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sign in/i })).toBeEnabled();
  });

  it('starts with empty fields, whatever .env the developer happens to have', async () => {
    // The guard on suite hermeticity. Login prefills from VITE_EMAIL / VITE_PASSWORD, so
    // before vitest.config.ts blanked them the whole file passed on a machine with no
    // `.env` and failed on one with it. If this goes red, the env isolation has regressed
    // and the other failures in this file are a consequence, not the cause.
    await renderRoute(<Login />, { url: '/login' });

    expect(screen.getByLabelText(/^email$/i)).toHaveValue('');
    expect(screen.getByLabelText(/^password$/i)).toHaveValue('');
  });

  it('asks for a new password when the user arrives from an invitation link', async () => {
    await renderRoute(<Login />, { url: '/login?token=invite-abc' });

    expect(screen.getByLabelText(/new password/i)).toBeInTheDocument();
  });

  it('sends the credentials to the connexion endpoint', async () => {
    mockRoute('POST', '/user/connexion', { ok: true, data: { user: { email: 'dev@example.com' } } });
    await renderRoute(<Login />, { url: '/login' });

    await signIn('dev@example.com', 'hunter2');

    await waitFor(() => expect(requestsFor('POST', '/user/connexion')).toHaveLength(1));
    expect(requestsFor('POST', '/user/connexion')[0].body).toEqual({
      email: 'dev@example.com',
      passwordUser: 'hunter2',
      newUserToken: null,
    });
  });

  it('passes the invitation token along, so the API knows this is a first sign-in', async () => {
    mockRoute('POST', '/user/connexion', { ok: true, data: { user: { email: 'new@example.com' } } });
    await renderRoute(<Login />, { url: '/login?token=invite-abc' });

    await signIn('new@example.com', 'brand-new');

    await waitFor(() => expect(requestsFor('POST', '/user/connexion')).toHaveLength(1));
    expect(requestsFor('POST', '/user/connexion')[0].body).toMatchObject({
      newUserToken: 'invite-abc',
    });
  });

  it('takes the user to their dashboard once signed in', async () => {
    mockRoute('POST', '/user/connexion', { ok: true, data: { user: { email: 'dev@example.com' } } });
    await renderRoute(<Login />, { url: '/login' });

    await signIn();

    await waitFor(() => expect(currentPath()).toBe('/dashboard'));
    expect(useUser.getState().user?.email).toBe('dev@example.com');
  });

  it('brings the user back to where they were heading, when the guard said so', async () => {
    mockRoute('POST', '/user/connexion', { ok: true, data: { user: { email: 'dev@example.com' } } });
    await renderRoute(<Login />, { url: '/login?next=%2Fkey%2Fkey-alpha' });

    await signIn();

    await waitFor(() => expect(currentPath()).toBe('/key/key-alpha'));
  });

  it('never follows a next that leaves this origin', async () => {
    mockRoute('POST', '/user/connexion', { ok: true, data: { user: { email: 'dev@example.com' } } });
    await renderRoute(<Login />, { url: '/login?next=' + encodeURIComponent('https://evil.example/') });

    await signIn();

    await waitFor(() => expect(currentPath()).toBe('/dashboard'));
  });

  it('keeps the user on the form and reports the reason when sign-in fails', async () => {
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
    mockRoute('POST', '/user/connexion', { ok: false, error: 'Wrong password' }, 401);
    await renderRoute(<Login />, { url: '/login' });

    await signIn();

    await waitFor(() => expect(alert).toHaveBeenCalledWith('Wrong password'));
    expect(currentPath()).toBe('/login');
    expect(useUser.getState().user).toBeNull();
  });

  it('disables the form while the request is in flight, so it cannot be sent twice', async () => {
    const pending = deferred<unknown>();
    mockRoute('POST', '/user/connexion', () => pending.promise);
    await renderRoute(<Login />, { url: '/login' });

    await signIn();

    expect(await screen.findByRole('button', { name: /signing in/i })).toBeDisabled();
    expect(screen.getByLabelText(/^email$/i)).toBeDisabled();

    pending.resolve({ ok: true, data: { user: { email: 'dev@example.com' } } });
    await waitFor(() => expect(currentPath()).toBe('/dashboard'));
  });

  it('remembers the email so the next visit can prefill it', async () => {
    mockRoute('POST', '/user/connexion', { ok: true, data: { user: { email: 'dev@example.com' } } });
    await renderRoute(<Login />, { url: '/login' });

    await signIn('remember@example.com', 'hunter2');

    await waitFor(() => expect(window.localStorage.getItem('email')).toBe('remember@example.com'));
  });
});
