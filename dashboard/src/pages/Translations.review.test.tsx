import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Translations from '@app/pages/Translations';
import { renderRoute } from '@app/__tests__/helpers/render';
import { mockRoute, requestsFor } from '@app/__tests__/helpers/http';
import { aProject, aTranslation, translationsPayload } from '@app/__tests__/helpers/fixtures';
import {
  expectNoVisibleText,
  expectVisibleText,
  findVisibleText,
  visibleText,
} from '@app/__tests__/helpers/queries';

/**
 * The human-review flow: the per-cell checkbox, the per-column "To review"/"Reviewed"
 * filter, the per-column sort, the index strip, the header progress line, and the
 * one-by-one review panel.
 *
 * The read-only view is covered in Translations.test.tsx and the other write paths in
 * Translations.interactions.test.tsx; this file is only the review surface.
 */

const KEY = 'key-alpha';
const OWNER = 'owner@example.com';

beforeEach(() => {
  // The team modal loads the member list as soon as the project details arrive.
  mockRoute('GET', '/project/users', { ok: true, data: { users: [] } });
});

async function showTranslations(key = KEY) {
  return await renderRoute(<Translations />, { url: `/translations/${key}`, pattern: '/translations/:key' });
}

function oneRow(overrides = {}) {
  return translationsPayload({
    translations: [aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello', reviewed_languages: '', ...overrides })],
    primaryLanguage: 'fr',
    supportedLanguages: ['fr', 'en'],
    apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
  });
}

describe('The review checkbox on a cell', () => {
  it('shows on a translated non-primary cell', async () => {
    mockRoute('GET', '/project/translations', oneRow());

    await showTranslations();
    await findVisibleText('Hello');

    expect(screen.getByRole('checkbox', { name: 'English reviewed' })).toBeInTheDocument();
  });

  it('is unchecked when the language is not in reviewed_languages', async () => {
    mockRoute('GET', '/project/translations', oneRow({ reviewed_languages: '' }));

    await showTranslations();
    await findVisibleText('Hello');

    expect(screen.getByRole('checkbox', { name: 'English reviewed' })).not.toBeChecked();
    expect(screen.getByText('Mark as reviewed')).toBeInTheDocument();
  });

  it('is checked when the language is in reviewed_languages', async () => {
    mockRoute('GET', '/project/translations', oneRow({ reviewed_languages: 'en' }));

    await showTranslations();
    await findVisibleText('Hello');

    const checkbox = screen.getByRole('checkbox', { name: 'English reviewed' });
    expect(checkbox).toBeChecked();
    expect(checkbox.closest('label')).toHaveTextContent('Reviewed');
  });

  it('never appears on the primary language column', async () => {
    mockRoute('GET', '/project/translations', oneRow());

    await showTranslations();
    await findVisibleText('Bonjour');

    expect(screen.queryByRole('checkbox', { name: 'French reviewed' })).not.toBeInTheDocument();
  });

  it('does not appear on a cell with no translation yet', async () => {
    mockRoute('GET', '/project/translations', oneRow({ en: null }));

    await showTranslations();
    await findVisibleText('Bonjour');

    expect(screen.queryByRole('checkbox', { name: 'English reviewed' })).not.toBeInTheDocument();
  });
});

describe('Marking a cell reviewed', () => {
  it('sends the language and true when the box is ticked, with the project key', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', oneRow({ reviewed_languages: '' }));
    mockRoute('PUT', '/project/translations/1/review', {
      ok: true,
      data: { translation: aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello', reviewed_languages: 'en' }) },
    });

    await showTranslations();
    await findVisibleText('Hello');
    await user.click(screen.getByRole('checkbox', { name: 'English reviewed' }));

    await waitFor(() => expect(requestsFor('PUT', '/project/translations/1/review')).toHaveLength(1));
    const request = requestsFor('PUT', '/project/translations/1/review')[0];
    expect(request.body).toEqual({ languages: ['en'], reviewed: true });
    expect(request.headers['authorization']).toBe(`Bearer ${KEY}`);
  });

  it('sends false when an already-reviewed box is unticked', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', oneRow({ reviewed_languages: 'en' }));
    mockRoute('PUT', '/project/translations/1/review', {
      ok: true,
      data: { translation: aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello', reviewed_languages: '' }) },
    });

    await showTranslations();
    await findVisibleText('Hello');
    await user.click(screen.getByRole('checkbox', { name: 'English reviewed' }));

    await waitFor(() => expect(requestsFor('PUT', '/project/translations/1/review')).toHaveLength(1));
    expect(requestsFor('PUT', '/project/translations/1/review')[0].body).toEqual({
      languages: ['en'],
      reviewed: false,
    });
  });

  it('reflects the API answer, not the tick itself', async () => {
    // The API is the source of truth for what actually got marked; a row that comes back
    // without the language the user just ticked must show as unchecked, not optimistic.
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', oneRow({ reviewed_languages: '' }));
    mockRoute('PUT', '/project/translations/1/review', {
      ok: true,
      data: { translation: aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello', reviewed_languages: '' }) },
    });

    await showTranslations();
    await findVisibleText('Hello');
    await user.click(screen.getByRole('checkbox', { name: 'English reviewed' }));

    await waitFor(() => expect(requestsFor('PUT', '/project/translations/1/review')).toHaveLength(1));
    expect(screen.getByRole('checkbox', { name: 'English reviewed' })).not.toBeChecked();
  });

  it('shows the API error and leaves the table in place when the review is refused', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', oneRow({ reviewed_languages: '' }));
    mockRoute('PUT', '/project/translations/1/review', { ok: false, error: 'Cannot mark reviewed' }, 400);

    await showTranslations();
    await findVisibleText('Hello');
    await user.click(screen.getByRole('checkbox', { name: 'English reviewed' }));

    expect(await screen.findByText('Cannot mark reviewed')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'English reviewed' })).not.toBeChecked();
    expect(visibleText('Bonjour')).toBeInTheDocument();
    expect(visibleText('Hello')).toBeInTheDocument();
  });
});

describe('Saving an inline edit', () => {
  it('marks the language reviewed locally, without a review request', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', oneRow({ reviewed_languages: '' }));
    mockRoute('PUT', '/project/translations/1', { ok: true });

    await showTranslations();
    await user.click(await findVisibleText('Hello'));
    const input = screen.getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'Good morning');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await expectVisibleText('Good morning');
    const checkbox = screen.getByRole('checkbox', { name: 'English reviewed' });
    expect(checkbox).toBeChecked();
    expect(checkbox.closest('label')).toHaveTextContent('Reviewed');
    expect(requestsFor('PUT', '/project/translations/1/review')).toHaveLength(0);
  });
});

describe('Filtering by review status', () => {
  const threeRows = () =>
    translationsPayload({
      translations: [
        aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello', reviewed_languages: 'en' }),
        aTranslation({ id: 2, fr: 'Au revoir', en: 'Goodbye', reviewed_languages: '' }),
        aTranslation({ id: 3, fr: 'Merci', en: null, reviewed_languages: '' }),
      ],
      primaryLanguage: 'fr',
      supportedLanguages: ['fr', 'en'],
      apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
    });

  it('shows every row by default', async () => {
    mockRoute('GET', '/project/translations', threeRows());

    await showTranslations();

    await expectVisibleText('Bonjour');
    expect(visibleText('Au revoir')).toBeInTheDocument();
    expect(visibleText('Merci')).toBeInTheDocument();
  });

  it('"To review" keeps only rows with a pending language', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', threeRows());

    await showTranslations();
    await findVisibleText('Bonjour');
    await user.selectOptions(screen.getByLabelText('Filter English by review'), 'unreviewed');

    expect(visibleText('Au revoir')).toBeInTheDocument();
    await expectNoVisibleText('Bonjour');
    // A row with nothing translated has nothing to review, so it belongs in neither list.
    await expectNoVisibleText('Merci');
  });

  it('"Reviewed" keeps only fully reviewed rows', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', threeRows());

    await showTranslations();
    await findVisibleText('Bonjour');
    await user.selectOptions(screen.getByLabelText('Filter English by review'), 'reviewed');

    expect(visibleText('Bonjour')).toBeInTheDocument();
    await expectNoVisibleText('Au revoir');
    await expectNoVisibleText('Merci');
  });
});

describe('Sorting the table', () => {
  it('orders newest first when selected', async () => {
    const user = userEvent.setup();
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({
        translations: [
          aTranslation({ id: 1, fr: 'Ancien', en: 'Old', created_at: '2020-01-01T00:00:00.000Z' }),
          aTranslation({ id: 2, fr: 'Nouveau', en: 'New', created_at: '2025-06-01T00:00:00.000Z' }),
        ],
        primaryLanguage: 'fr',
        supportedLanguages: ['fr', 'en'],
        apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
      }),
    );

    const rendered = await showTranslations();
    await findVisibleText('Ancien');
    await user.selectOptions(screen.getByLabelText('Sort by French'), 'newest');

    await waitFor(() => {
      const ids = Array.from(rendered.container.querySelectorAll('tbody tr')).map((tr) => tr.id);
      expect(ids).toEqual(['translation-2', 'translation-1']);
    });
  });

  it('orders oldest first when selected', async () => {
    const user = userEvent.setup();
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({
        translations: [
          aTranslation({ id: 2, fr: 'Nouveau', en: 'New', created_at: '2025-06-01T00:00:00.000Z' }),
          aTranslation({ id: 1, fr: 'Ancien', en: 'Old', created_at: '2020-01-01T00:00:00.000Z' }),
        ],
        primaryLanguage: 'fr',
        supportedLanguages: ['fr', 'en'],
        apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
      }),
    );

    const rendered = await showTranslations();
    await findVisibleText('Ancien');
    await user.selectOptions(screen.getByLabelText('Sort by French'), 'oldest');

    await waitFor(() => {
      const ids = Array.from(rendered.container.querySelectorAll('tbody tr')).map((tr) => tr.id);
      expect(ids).toEqual(['translation-1', 'translation-2']);
    });
  });
});

describe('Sorting from a column header', () => {
  const unsortedRows = () =>
    translationsPayload({
      translations: [
        aTranslation({ id: 1, fr: 'Bonjour', en: 'Zebra' }),
        aTranslation({ id: 2, fr: 'Zebre', en: 'Apple' }),
      ],
      primaryLanguage: 'fr',
      supportedLanguages: ['fr', 'en'],
      apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
    });

  const rowIds = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('tbody tr')).map((tr) => tr.id);

  it('reads A to Z on the primary column by default', async () => {
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({
        translations: [
          aTranslation({ id: 1, fr: 'Zebre', en: 'Zebra' }),
          aTranslation({ id: 2, fr: 'Bonjour', en: 'Hello' }),
        ],
        primaryLanguage: 'fr',
        supportedLanguages: ['fr', 'en'],
        apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
      }),
    );

    const rendered = await showTranslations();
    await findVisibleText('Bonjour');

    expect(rowIds(rendered.container)).toEqual(['translation-2', 'translation-1']);
  });

  it('sorts on the column the reader picks, not on the primary one', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', unsortedRows());

    const rendered = await showTranslations();
    await findVisibleText('Bonjour');
    await user.selectOptions(screen.getByLabelText('Sort by English'), 'az');

    await waitFor(() => expect(rowIds(rendered.container)).toEqual(['translation-2', 'translation-1']));
  });

  it('reverses that column on Z to A', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', unsortedRows());

    const rendered = await showTranslations();
    await findVisibleText('Bonjour');
    await user.selectOptions(screen.getByLabelText('Sort by English'), 'za');

    await waitFor(() => expect(rowIds(rendered.container)).toEqual(['translation-1', 'translation-2']));
  });

  it('leaves the other columns neutral, because only one column sorts at a time', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', unsortedRows());

    await showTranslations();
    await findVisibleText('Bonjour');
    expect(screen.getByLabelText('Sort by French')).toHaveValue('az');

    await user.selectOptions(screen.getByLabelText('Sort by English'), 'az');

    expect(screen.getByLabelText('Sort by English')).toHaveValue('az');
    expect(screen.getByLabelText('Sort by French')).toHaveValue('');
  });

  it('sorts by namespace from the namespace header', async () => {
    const user = userEvent.setup();
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({
        translations: [
          aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello', namespace: 'zebra' }),
          aTranslation({ id: 2, fr: 'Zebre', en: 'Zebra', namespace: 'alpha' }),
        ],
        primaryLanguage: 'fr',
        supportedLanguages: ['fr', 'en'],
        apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
      }),
    );

    const rendered = await showTranslations();
    await findVisibleText('Bonjour');
    await user.selectOptions(screen.getByLabelText('Sort by Namespace'), 'az');

    await waitFor(() => expect(rowIds(rendered.container)).toEqual(['translation-2', 'translation-1']));
  });
});

describe('Filtering one language by review', () => {
  const twoLanguages = () =>
    translationsPayload({
      translations: [
        aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello', de: 'Hallo', reviewed_languages: 'en' }),
        aTranslation({ id: 2, fr: 'Merci', en: 'Thanks', de: 'Danke', reviewed_languages: 'de' }),
      ],
      primaryLanguage: 'fr',
      supportedLanguages: ['fr', 'en', 'de'],
      apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
    });

  it('reads that column\u2019s own cell, so two columns disagree about the same row', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', twoLanguages());

    await showTranslations();
    await findVisibleText('Bonjour');

    await user.selectOptions(screen.getByLabelText('Filter English by review'), 'reviewed');
    expect(visibleText('Bonjour')).toBeInTheDocument();
    await expectNoVisibleText('Merci');

    await user.selectOptions(screen.getByLabelText('Filter English by review'), 'all');
    await user.selectOptions(screen.getByLabelText('Filter German by review'), 'reviewed');
    expect(visibleText('Merci')).toBeInTheDocument();
    await expectNoVisibleText('Bonjour');
  });

  it('combines the columns, keeping only the rows every filter accepts', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', twoLanguages());

    await showTranslations();
    await findVisibleText('Bonjour');

    await user.selectOptions(screen.getByLabelText('Filter English by review'), 'reviewed');
    await user.selectOptions(screen.getByLabelText('Filter German by review'), 'reviewed');

    await expectNoVisibleText('Bonjour');
    await expectNoVisibleText('Merci');
  });

  it('is not offered on the primary column, which nobody reviews', async () => {
    mockRoute('GET', '/project/translations', twoLanguages());

    await showTranslations();
    await findVisibleText('Bonjour');

    expect(screen.queryByLabelText('Filter French by review')).not.toBeInTheDocument();
  });
});

describe('The index strip', () => {
  // Local noon, so the day is the same one whatever timezone the suite runs in.
  const atLocalNoon = (year: number, month: number, day: number) =>
    new Date(year, month - 1, day, 12).toISOString();

  const datedRows = () =>
    translationsPayload({
      translations: [
        aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello', created_at: atLocalNoon(2020, 1, 2) }),
        aTranslation({ id: 2, fr: 'Zebre', en: 'Zebra', created_at: atLocalNoon(2025, 6, 15) }),
      ],
      primaryLanguage: 'fr',
      supportedLanguages: ['fr', 'en'],
      apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
    });

  it('shows letters while the table is alphabetical', async () => {
    mockRoute('GET', '/project/translations', datedRows());

    await showTranslations();
    await findVisibleText('Bonjour');

    const strip = screen.getByTestId('index-strip');
    expect(within(strip).getByRole('button', { name: 'Scroll to letter A' })).toBeInTheDocument();
    expect(within(strip).getByRole('button', { name: 'Scroll to letter Z' })).toBeInTheDocument();
  });

  it('reverses the letters on Z to A', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', datedRows());

    await showTranslations();
    await findVisibleText('Bonjour');
    await user.selectOptions(screen.getByLabelText('Sort by French'), 'za');

    const labels = within(screen.getByTestId('index-strip'))
      .getAllByRole('button')
      .map((button) => button.textContent);
    expect(labels[0]).toBe('Z');
    expect(labels[labels.length - 1]).toBe('A');
  });

  it('shows DD/MM instead of letters once the table is ordered by date', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', datedRows());

    await showTranslations();
    await findVisibleText('Bonjour');
    await user.selectOptions(screen.getByLabelText('Sort by French'), 'newest');

    const strip = screen.getByTestId('index-strip');
    await waitFor(() =>
      expect(
        within(strip)
          .getAllByRole('button')
          .map((button) => button.textContent),
      ).toEqual(['15/06', '02/01']),
    );
    expect(within(strip).queryByRole('button', { name: 'Scroll to letter A' })).not.toBeInTheDocument();
  });

  it('scrolls to the row of the date it names', async () => {
    const user = userEvent.setup();
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    mockRoute('GET', '/project/translations', datedRows());

    await showTranslations();
    await findVisibleText('Bonjour');
    await user.selectOptions(screen.getByLabelText('Sort by French'), 'oldest');
    await user.click(await screen.findByRole('button', { name: 'Scroll to date 15/06' }));

    expect(scrollIntoView).toHaveBeenCalled();
  });
});

describe('Resizing a column', () => {
  const widthOf = (element: HTMLElement) => {
    const width = parseInt(element.style.width, 10);
    // Guarded, because `expect(NaN).toBe(NaN)` passes: an element with no width at all
    // would otherwise satisfy every comparison below.
    expect(Number.isFinite(width)).toBe(true);
    return width;
  };

  const drag = (handle: HTMLElement, by: number) => {
    fireEvent.mouseDown(handle, { clientX: 0 });
    fireEvent.mouseMove(document, { clientX: by });
    fireEvent.mouseUp(document, { clientX: by });
  };

  const frenchHeader = async () => (await screen.findByText('French')).closest('th')!;

  it('keeps the width the reader drags the handle to', async () => {
    mockRoute('GET', '/project/translations', oneRow());

    await showTranslations();
    await findVisibleText('Bonjour');

    const header = await frenchHeader();
    const before = widthOf(header);

    drag(within(header).getByRole('separator'), 120);

    await waitFor(() => expect(widthOf(header)).toBe(before + 120));
  });

  it('sizes the table to the sum of its columns, not to its content', async () => {
    // The regression this guards: the table was `w-max`, so it was as wide as the longest
    // sentence in it. Under `table-fixed` a table wider than its columns hands the slack
    // out among them, which sprang a narrowed column straight back to full width and made
    // the handle look broken.
    mockRoute('GET', '/project/translations', oneRow());

    await showTranslations();
    await findVisibleText('Bonjour');

    const table = (await frenchHeader()).closest('table')!;
    // The first header is the actions column: markup, not a table column, and 48px wide.
    const columns = Array.from(table.querySelectorAll('thead th')).slice(1) as HTMLElement[];
    const total = columns.reduce((sum, column) => sum + widthOf(column), 0);

    expect(widthOf(table)).toBe(total + 48);
  });

  it('narrows the table with the column', async () => {
    mockRoute('GET', '/project/translations', oneRow());

    await showTranslations();
    await findVisibleText('Bonjour');

    const header = await frenchHeader();
    const table = header.closest('table')! as HTMLElement;
    const before = { column: widthOf(header), table: widthOf(table) };

    drag(within(header).getByRole('separator'), -100);

    await waitFor(() => expect(widthOf(header)).toBe(before.column - 100));
    expect(widthOf(table)).toBe(before.table - 100);
  });

  it('will not let a column collapse past its floor', async () => {
    mockRoute('GET', '/project/translations', oneRow());

    await showTranslations();
    await findVisibleText('Bonjour');

    const header = await frenchHeader();
    drag(within(header).getByRole('separator'), -5000);

    await waitFor(() => expect(widthOf(header)).toBe(80));
  });
});

describe('The review progress line', () => {
  it('counts rows whose every translated language is reviewed against rows that have anything to review', async () => {
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({
        translations: [
          aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello', reviewed_languages: 'en' }),
          aTranslation({ id: 2, fr: 'Au revoir', en: 'Goodbye', reviewed_languages: '' }),
          // Nothing translated: not counted on either side of the fraction.
          aTranslation({ id: 3, fr: 'Merci', en: null, reviewed_languages: '' }),
        ],
        primaryLanguage: 'fr',
        supportedLanguages: ['fr', 'en'],
        apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
      }),
    );

    await showTranslations();
    await findVisibleText('Bonjour');

    expect(await screen.findByTestId('review-progress')).toHaveTextContent('1 of 2 rows reviewed');
  });
});

describe('Reviewing one by one', () => {
  const twoPending = () =>
    translationsPayload({
      translations: [
        aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello', de: 'Hallo', reviewed_languages: '' }),
        aTranslation({ id: 2, fr: 'Bonsoir', en: 'Goodbye', de: 'Tschüss', reviewed_languages: 'en' }),
      ],
      primaryLanguage: 'fr',
      supportedLanguages: ['fr', 'en', 'de'],
      apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
    });

  async function openReviewMode() {
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Review one by one' }));
    return user;
  }

  it('shows one row at a time, starting with the first pending row', async () => {
    mockRoute('GET', '/project/translations', twoPending());

    await showTranslations();
    await findVisibleText('Bonjour');
    await openReviewMode();

    const panel = screen.getByTestId('review-panel');
    expect(panel).toHaveTextContent('Review 1 of 2');
    expect(panel).toHaveTextContent('Bonjour');
    expect(screen.queryByText('Bonsoir')).not.toBeInTheDocument();
  });

  it('moves to the next row on Skip, and back on Previous', async () => {
    mockRoute('GET', '/project/translations', twoPending());

    await showTranslations();
    await findVisibleText('Bonjour');
    const user = await openReviewMode();

    await user.click(screen.getByRole('button', { name: 'Skip' }));
    expect(screen.getByTestId('review-panel')).toHaveTextContent('Review 2 of 2');
    expect(screen.getByTestId('review-panel')).toHaveTextContent('Bonsoir');

    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(screen.getByTestId('review-panel')).toHaveTextContent('Review 1 of 2');
    expect(screen.getByTestId('review-panel')).toHaveTextContent('Bonjour');
  });

  it('sends every pending language of the row in one request when approving all', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', twoPending());
    mockRoute('PUT', '/project/translations/1/review', {
      ok: true,
      data: {
        translation: aTranslation({
          id: 1,
          fr: 'Bonjour',
          en: 'Hello',
          de: 'Hallo',
          reviewed_languages: 'en,de',
        }),
      },
    });

    await showTranslations();
    await findVisibleText('Bonjour');
    await openReviewMode();
    await user.click(screen.getByRole('button', { name: 'Approve all languages' }));

    await waitFor(() => expect(requestsFor('PUT', '/project/translations/1/review')).toHaveLength(1));
    expect(requestsFor('PUT', '/project/translations/1/review')[0].body).toEqual({
      languages: ['en', 'de'],
      reviewed: true,
    });
  });

  it('moves the queue forward once a row is fully approved', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', twoPending());
    mockRoute('PUT', '/project/translations/1/review', {
      ok: true,
      data: {
        translation: aTranslation({
          id: 1,
          fr: 'Bonjour',
          en: 'Hello',
          de: 'Hallo',
          reviewed_languages: 'en,de',
        }),
      },
    });

    await showTranslations();
    await findVisibleText('Bonjour');
    await openReviewMode();
    await user.click(screen.getByRole('button', { name: 'Approve all languages' }));

    await waitFor(() => {
      const panel = screen.getByTestId('review-panel');
      expect(panel).toHaveTextContent('Review 1 of 1');
      expect(panel).toHaveTextContent('Bonsoir');
    });
  });

  it('says nothing is left once the whole queue is approved', async () => {
    const user = userEvent.setup();
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({
        translations: [aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello', reviewed_languages: '' })],
        primaryLanguage: 'fr',
        supportedLanguages: ['fr', 'en'],
        apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
      }),
    );
    mockRoute('PUT', '/project/translations/1/review', {
      ok: true,
      data: { translation: aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello', reviewed_languages: 'en' }) },
    });

    await showTranslations();
    await findVisibleText('Bonjour');
    await openReviewMode();
    await user.click(screen.getByRole('button', { name: 'Approve all languages' }));

    expect(await screen.findByText('Nothing left to review')).toBeInTheDocument();
  });

  it('returns to the table on "Back to the table"', async () => {
    mockRoute('GET', '/project/translations', twoPending());

    await showTranslations();
    await findVisibleText('Bonjour');
    const user = await openReviewMode();
    const panel = screen.getByTestId('review-panel');

    // The toolbar's own toggle also reads "Back to the table" once review mode is on, so
    // the click has to be scoped to the panel's own button.
    await user.click(within(panel).getByRole('button', { name: 'Back to the table' }));

    expect(screen.queryByTestId('review-panel')).not.toBeInTheDocument();
    await expectVisibleText('Bonsoir');
    expect(screen.getByRole('button', { name: 'Review one by one' })).toBeInTheDocument();
  });
});
