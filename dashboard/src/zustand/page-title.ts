import { useEffect } from 'react';
import { create } from 'zustand';

interface PageTitleState {
  /** The title the current page publishes into the top bar; empty when it has none. */
  title: string;
  setTitle: (title: string) => void;
}

/**
 * The title of the screen, shown in the top bar rather than inside the page.
 *
 * A project's translation page has a wide toolbar and a column of counts on the right; a
 * full-width `<h1>` above them pushed that column off the screen. The bar already spans the
 * window and has room to spare, so the title lives there.
 */
export const usePageTitle = create<PageTitleState>((set) => ({
  title: '',
  setTitle: (title) => set({ title }),
}));

/** Publish a title into the top bar for as long as the page is mounted. */
export function useSetPageTitle(title: string) {
  useEffect(() => {
    usePageTitle.getState().setTitle(title);
    return () => usePageTitle.getState().setTitle('');
  }, [title]);
}
