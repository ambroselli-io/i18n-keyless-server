import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import { resetHttp } from './http';
import useUser from '@app/zustand/user';

// jsdom implements neither of these, and both are called during a normal render:
// `matchMedia` by the responsive hooks, `scrollIntoView` by the table and by radix.
beforeEach(() => {
  if (!window.matchMedia) {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }
  Element.prototype.scrollIntoView ??= () => {};

  // The router scrolls the window after every navigation; jsdom throws "not implemented".
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;

  // Radix measures its triggers with ResizeObserver, which jsdom does not implement.
  const globals = window as unknown as Record<string, unknown>;
  if (!globals.ResizeObserver) {
    globals.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }

  // jsdom throws "not implemented" on alert. Login calls it on a failed sign-in.
  vi.spyOn(window, 'alert').mockImplementation(() => {});

  window.localStorage.clear();
  // The store is a module singleton: a user signed in by one test is still signed in for
  // the next one in the same file. Clearing localStorage alone does not undo that.
  useUser.setState({ user: null });
  resetHttp();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
