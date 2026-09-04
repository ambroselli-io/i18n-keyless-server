import { screen, waitFor, within } from '@testing-library/react';

/**
 * `TruncatedText` renders every table cell twice: once inside an `aria-hidden` div used
 * only to measure the full height, and once visibly. A plain `getByText` therefore reports
 * "found multiple elements" for any cell value.
 *
 * These helpers ask only about what a user can actually perceive, which is also the
 * assertion worth keeping — the measuring div is an implementation detail of the current
 * table and will not survive a rewrite.
 */
const IGNORE_HIDDEN = '[aria-hidden="true"], [aria-hidden="true"] *, script, style';

export function visibleText(text: string | RegExp) {
  return screen.getByText(text, { ignore: IGNORE_HIDDEN });
}

export function findVisibleText(text: string | RegExp) {
  return screen.findByText(text, { ignore: IGNORE_HIDDEN });
}

export function queryVisibleText(text: string | RegExp) {
  return screen.queryByText(text, { ignore: IGNORE_HIDDEN });
}

export function visibleTextWithin(container: HTMLElement, text: string | RegExp) {
  return within(container).getByText(text, { ignore: IGNORE_HIDDEN });
}

/**
 * Wait until `text` is on screen, re-querying each attempt.
 *
 * Use this, not `expect(await findVisibleText(x)).toBeInTheDocument()`, after anything that
 * updates state. `findBy` resolves with a node and hands it back; if React re-renders and
 * replaces that node before the assertion runs — which is exactly what happens when a row
 * object is swapped or a form unmounts — the held reference is detached and the assertion
 * fails with "element could not be found in the document". That produced a roughly one-in-ten
 * flake here before this helper existed.
 */
export async function expectVisibleText(text: string | RegExp) {
  await waitFor(() => {
    if (queryVisibleText(text) === null) {
      throw new Error(`Timed out waiting for visible text: ${text}`);
    }
  });
}

/** The opposite: wait until `text` is gone, re-querying each attempt. */
export async function expectNoVisibleText(text: string | RegExp) {
  await waitFor(() => {
    if (queryVisibleText(text) !== null) {
      throw new Error(`Timed out waiting for visible text to disappear: ${text}`);
    }
  });
}
