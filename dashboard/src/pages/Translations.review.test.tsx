import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Translations from '@app/pages/Translations';
import { renderRoute } from '@app/__tests__/helpers/render';
import { mockRoute, requestsFor } from '@app/__tests__/helpers/http';
import { aProject, aTranslation, translationsPayload } from '@app/__tests__/helpers/fixtures';
import { expectNoVisibleText, expectVisibleText, findVisibleText, visibleText } from '@app/__tests__/helpers/queries';

/**
 * The human-review flow: the per-cell checkbox, the "To review"/"Reviewed" filter, the
 * newest/oldest sort, the header progress line, and the one-by-one review panel.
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
    translations: [
      aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello', reviewed_languages: '', ...overrides }),
    ],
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
    await user.selectOptions(screen.getByLabelText('Filter by review'), 'unreviewed');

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
    await user.selectOptions(screen.getByLabelText('Filter by review'), 'reviewed');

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
    await user.selectOptions(screen.getByLabelText('Sort'), 'newest');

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
    await user.selectOptions(screen.getByLabelText('Sort'), 'oldest');

    await waitFor(() => {
      const ids = Array.from(rendered.container.querySelectorAll('tbody tr')).map((tr) => tr.id);
      expect(ids).toEqual(['translation-1', 'translation-2']);
    });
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
        aTranslation({ id: 2, fr: 'Au revoir', en: 'Goodbye', de: 'Tschüss', reviewed_languages: 'en' }),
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
    expect(screen.queryByText('Au revoir')).not.toBeInTheDocument();
  });

  it('moves to the next row on Skip, and back on Previous', async () => {
    mockRoute('GET', '/project/translations', twoPending());

    await showTranslations();
    await findVisibleText('Bonjour');
    const user = await openReviewMode();

    await user.click(screen.getByRole('button', { name: 'Skip' }));
    expect(screen.getByTestId('review-panel')).toHaveTextContent('Review 2 of 2');
    expect(screen.getByTestId('review-panel')).toHaveTextContent('Au revoir');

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
      expect(panel).toHaveTextContent('Au revoir');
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
    await expectVisibleText('Au revoir');
    expect(screen.getByRole('button', { name: 'Review one by one' })).toBeInTheDocument();
  });
});
