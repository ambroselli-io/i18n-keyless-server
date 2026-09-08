import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Translations from '@app/pages/Translations';
import { usePageTitle } from '@app/zustand/page-title';
import { renderRoute } from '@app/__tests__/helpers/render';
import { mockRoute, requestsFor, deferred } from '@app/__tests__/helpers/http';
import { aProject, aTranslation, translationsPayload } from '@app/__tests__/helpers/fixtures';
import {
  expectVisibleText,
  findVisibleText,
  queryVisibleText,
  visibleText,
} from '@app/__tests__/helpers/queries';

const KEY = 'key-alpha';

beforeEach(() => {
  // The team modal loads the member list as soon as the project details arrive.
  mockRoute('GET', '/project/users', { ok: true, data: { users: [] } });
});

async function showTranslations(key = KEY) {
  return await renderRoute(<Translations />, { url: `/translations/${key}`, pattern: '/translations/:key' });
}

describe('Translations loading and failure', () => {
  it('says it is loading until the translations arrive', async () => {
    const pending = deferred<unknown>();
    mockRoute('GET', '/project/translations', () => pending.promise);

    await showTranslations();

    expect(screen.getByText('Loading translations...')).toBeInTheDocument();

    pending.resolve(translationsPayload());
    await waitFor(() => expect(screen.queryByText('Loading translations...')).not.toBeInTheDocument());
  });

  it('shows the reason the API gave when the request is refused', async () => {
    mockRoute('GET', '/project/translations', { ok: false, error: 'Unknown API key' }, 401);

    await showTranslations();

    expect(await screen.findByText('Unknown API key')).toBeInTheDocument();
  });

  it('falls back to a generic message when the API refuses without one', async () => {
    mockRoute('GET', '/project/translations', { ok: false });

    await showTranslations();

    expect(await screen.findByText('Failed to fetch translations')).toBeInTheDocument();
  });
});

describe('Translations project identity', () => {
  it('authenticates with the key taken from the URL', async () => {
    // The project key is the bearer token. Sending the wrong one, or none, returns another
    // tenant's data or a 401 — this is the assertion that pins the multi-tenant boundary.
    mockRoute('GET', '/project/translations', translationsPayload());

    await showTranslations('key-beta');

    await waitFor(() => expect(requestsFor('GET', '/project/translations')).toHaveLength(1));
    expect(requestsFor('GET', '/project/translations')[0].headers['authorization']).toBe('Bearer key-beta');
  });

  it('shows the project name, the key and how many translations there are', async () => {
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({
        translations: [aTranslation({ id: 1 }), aTranslation({ id: 2 })],
        apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY }),
      }),
    );

    await showTranslations();

    // The title itself is in the top bar now, published by the page: see the assertion on
    // the store below and components/header.test.tsx for where it is rendered.
    expect(await screen.findByText(/2 translations/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: KEY })).toBeInTheDocument();
  });

  it('publishes its title to the top bar, and takes it back down on leaving', async () => {
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({ apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY }) }),
    );

    const rendered = await showTranslations();
    await waitFor(() => expect(usePageTitle.getState().title).toBe('Translations - Alpha'));

    rendered.unmount();
    expect(usePageTitle.getState().title).toBe('');
  });

  it('copies the API key when the user clicks it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({ apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY }) }),
    );

    await showTranslations();

    await user.click(await screen.findByRole('button', { name: KEY }));

    expect(writeText).toHaveBeenCalledWith(KEY);
    expect(alert).toHaveBeenCalledWith('API key copied to clipboard');
  });
});

describe('Translations table', () => {
  it('names each language column in full rather than by its code', async () => {
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({
        translations: [aTranslation({ id: 1 })],
        primaryLanguage: 'fr',
        supportedLanguages: ['fr', 'en', 'de'],
      }),
    );

    await showTranslations();

    expect(await screen.findByText('French')).toBeInTheDocument();
    expect(screen.getByText('English')).toBeInTheDocument();
    expect(screen.getByText('German')).toBeInTheDocument();
  });

  it('falls back to the raw code for a language the display map does not know', async () => {
    // The map is a hand-maintained list. A code missing from it must still produce a usable
    // column rather than a blank header.
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({
        translations: [aTranslation({ id: 1 })],
        primaryLanguage: 'fr',
        supportedLanguages: ['fr', 'zz'],
      }),
    );

    await showTranslations();

    expect(await screen.findByText('zz')).toBeInTheDocument();
  });

  it('shows the source text and its translations in the row', async () => {
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({
        translations: [aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello' })],
        primaryLanguage: 'fr',
        supportedLanguages: ['fr', 'en'],
      }),
    );

    await showTranslations();

    await expectVisibleText('Bonjour');
    expect(visibleText('Hello')).toBeInTheDocument();
  });

  it('shows no rows when the project has no translations yet', async () => {
    mockRoute('GET', '/project/translations', translationsPayload({ translations: [] }));

    await showTranslations();

    expect(await screen.findByText(/0 translations/)).toBeInTheDocument();
    expect(queryVisibleText('Bonjour')).toBeNull();
  });
});

describe('Translations filters', () => {
  const withOneMissing = translationsPayload({
    translations: [
      aTranslation({ id: 1, fr: 'Complet', en: 'Complete' }),
      aTranslation({ id: 2, fr: 'Incomplet', en: null }),
    ],
    primaryLanguage: 'fr',
    supportedLanguages: ['fr', 'en'],
  });

  it('keeps only the rows with a gap when the user asks for missing translations', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', withOneMissing);

    await showTranslations();
    await user.click(await screen.findByRole('button', { name: 'Missing translations' }));

    expect(visibleText('Incomplet')).toBeInTheDocument();
    expect(queryVisibleText('Complet')).toBeNull();
  });

  it('offers the way back to the full list once filtered', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', withOneMissing);

    await showTranslations();
    await user.click(await screen.findByRole('button', { name: 'Missing translations' }));
    await user.click(screen.getByRole('button', { name: 'Show all translations' }));

    expect(visibleText('Complet')).toBeInTheDocument();
    expect(visibleText('Incomplet')).toBeInTheDocument();
  });

  it('does not offer a namespace filter when everything is in one namespace', async () => {
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({
        translations: [aTranslation({ id: 1, namespace: null }), aTranslation({ id: 2, namespace: null })],
      }),
    );

    await showTranslations();

    await screen.findByText(/2 translations/);
    expect(screen.queryByLabelText('Filter by namespace')).not.toBeInTheDocument();
  });

  it('filters by namespace once there is more than one', async () => {
    const user = userEvent.setup();
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({
        translations: [
          aTranslation({ id: 1, fr: 'Depuis emails', namespace: 'emails' }),
          aTranslation({ id: 2, fr: 'Depuis defaut', namespace: null }),
        ],
        primaryLanguage: 'fr',
        supportedLanguages: ['fr', 'en'],
      }),
    );

    await showTranslations();
    const select = await screen.findByLabelText('Filter by namespace');
    // A row with no namespace is shown under "default", so the option list is the two
    // namespaces the data actually uses, not just the explicit one.
    expect(within(select).getByRole('option', { name: 'emails' })).toBeInTheDocument();
    expect(within(select).getByRole('option', { name: 'default' })).toBeInTheDocument();

    await user.selectOptions(select, 'emails');

    expect(visibleText('Depuis emails')).toBeInTheDocument();
    expect(queryVisibleText('Depuis defaut')).toBeNull();
  });
});

describe('Translations editing', () => {
  it('opens the new-translation form on request', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', translationsPayload({ primaryLanguage: 'fr' }));

    await showTranslations();
    await user.click(await screen.findByRole('button', { name: '+ New translation' }));

    expect(screen.getByRole('heading', { name: 'Add New Translation' })).toBeInTheDocument();
    expect(screen.getByLabelText(/Text \(FR\)/)).toBeInTheDocument();
  });

  it('deletes a translation against the project key and drops it from the table', async () => {
    const user = userEvent.setup();
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({
        translations: [aTranslation({ id: 7, fr: 'A supprimer', en: 'To delete' })],
        primaryLanguage: 'fr',
        supportedLanguages: ['fr', 'en'],
      }),
    );
    mockRoute('DELETE', '/project/translations/7', { ok: true });

    await showTranslations();
    await findVisibleText('A supprimer');
    // Delete lives behind the per-row action menu, so the menu has to be opened first.
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('button', { name: 'Delete translation' }));

    await waitFor(() => expect(requestsFor('DELETE', '/project/translations/7')).toHaveLength(1));
    expect(requestsFor('DELETE', '/project/translations/7')[0].headers['authorization']).toBe(
      `Bearer ${KEY}`,
    );
    await waitFor(() => expect(queryVisibleText('A supprimer')).toBeNull());
  });
});

describe('Translations agent setup', () => {
  // The MCP card names no project and carries no key, so it left the project toolbar for
  // its own page in the top bar. Its content is covered by McpCard.test.tsx and the page
  // by AgentSetup.test.tsx; the gate here is that the project page no longer offers it.
  it('does not offer the agent card, which is not project-specific', async () => {
    mockRoute('GET', '/project/translations', translationsPayload());
    await showTranslations();

    await screen.findByRole('button', { name: '+ New translation' });

    expect(screen.queryByRole('button', { name: 'Use from your agent' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /Operate it from your agent/ })).not.toBeInTheDocument();
  });
});
