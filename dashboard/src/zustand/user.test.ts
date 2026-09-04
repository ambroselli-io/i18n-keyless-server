import { describe, expect, it, vi } from 'vitest';
import type { User } from '@app/types/user';

const STORAGE_KEY = 'i18nkeyless-zustand-user-store';

async function loadStore() {
  vi.resetModules();
  return (await import('@app/zustand/user')).default;
}

function aUser(overrides: Partial<User> = {}): User {
  return { email: 'dev@example.com', ...overrides } as User;
}

describe('zustand/user', () => {
  it('starts with no user', async () => {
    const useUser = await loadStore();
    expect(useUser.getState().user).toBeNull();
  });

  it('holds the user that setUser is given', async () => {
    const useUser = await loadStore();

    useUser.getState().setUser(aUser({ email: 'someone@example.com' }));

    expect(useUser.getState().user?.email).toBe('someone@example.com');
  });

  it('clears the user when set to null, which is how sign-out works', async () => {
    const useUser = await loadStore();
    useUser.getState().setUser(aUser());

    useUser.getState().setUser(null);

    expect(useUser.getState().user).toBeNull();
  });

  it('accepts a direct setState, which is the path Login and refreshUser use', async () => {
    // Both write `useUser.setState({ user })` rather than calling `setUser`. If the store
    // ever gains logic inside `setUser`, those two call sites bypass it silently.
    const useUser = await loadStore();

    useUser.setState({ user: aUser({ email: 'login@example.com' }) });

    expect(useUser.getState().user?.email).toBe('login@example.com');
  });

  it('writes the user to localStorage so a reload keeps them signed in', async () => {
    const useUser = await loadStore();

    useUser.getState().setUser(aUser({ email: 'persisted@example.com' }));

    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(stored.state.user.email).toBe('persisted@example.com');
    expect(stored.version).toBe(1);
  });

  it('reads an existing user back out of localStorage on import', async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ state: { user: { email: 'returning@example.com' } }, version: 1 }),
    );

    const useUser = await loadStore();

    // A plain SPA: nothing is rendered before the browser runs, so the store can read the
    // session as soon as it loads.
    expect(useUser.getState().user?.email).toBe('returning@example.com');
  });

  it('starts empty rather than throwing when the stored value is corrupt', async () => {
    window.localStorage.setItem(STORAGE_KEY, 'not json at all');
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const useUser = await loadStore();

    expect(useUser.getState().user).toBeNull();
  });

  it('ignores a payload written by an older store version', async () => {
    // No migrate function is declared, so persist drops mismatched versions. Pinning it
    // means a future bump to version 2 has to decide what happens to signed-in users.
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ state: { user: { email: 'old@example.com' } }, version: 0 }),
    );

    const useUser = await loadStore();

    expect(useUser.getState().user).toBeNull();
  });
});
