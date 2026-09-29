import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Translations from '@app/pages/Translations';
import useUser from '@app/zustand/user';
import { renderRoute } from '@app/__tests__/helpers/render';
import { mockRoute, requestsFor, deferred } from '@app/__tests__/helpers/http';
import { aProject, aTranslation, translationsPayload } from '@app/__tests__/helpers/fixtures';
import {
  expectNoVisibleText,
  expectVisibleText,
  findVisibleText,
  visibleText,
} from '@app/__tests__/helpers/queries';

/**
 * The write paths of the translations screen: inline editing, AI translation, adding a
 * row, and team membership. Every one of these sends a mutating request with the project
 * key as its bearer token, so each test asserts the token as well as the payload.
 *
 * The read-only view is covered in Translations.test.tsx.
 */

const KEY = 'key-alpha';
const OWNER = 'owner@example.com';

beforeEach(() => {
  mockRoute('GET', '/project/users', { ok: true, data: { users: [] } });
});

async function showTranslations(key = KEY) {
  return await renderRoute(<Translations />, { url: `/translations/${key}`, pattern: '/translations/:key' });
}

function oneRow(overrides = {}) {
  return translationsPayload({
    translations: [aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello', ...overrides })],
    primaryLanguage: 'fr',
    supportedLanguages: ['fr', 'en'],
    apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
  });
}

describe('Editing a translation in place', () => {
  it('turns the cell into an input when clicked', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', oneRow());

    await showTranslations();
    await user.click(await findVisibleText('Hello'));

    expect(screen.getByRole('textbox')).toHaveValue('Hello');
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('saves the new text against the language and the project key', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('PUT', '/project/translations/1', { ok: true });

    await showTranslations();
    await user.click(await findVisibleText('Hello'));
    const input = screen.getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'Good morning');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(requestsFor('PUT', '/project/translations/1')).toHaveLength(1));
    const request = requestsFor('PUT', '/project/translations/1')[0];
    expect(request.body).toEqual({ language: 'en', value: 'Good morning' });
    expect(request.headers['authorization']).toBe(`Bearer ${KEY}`);
  });

  it('shows the saved text once the API accepts it', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('PUT', '/project/translations/1', { ok: true });

    await showTranslations();
    await user.click(await findVisibleText('Hello'));
    const input = screen.getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'Good morning');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await expectVisibleText('Good morning');
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('keeps the cell open and shows why when the save is refused', async () => {
    // Closing the editor on failure would look like the edit had been accepted.
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('PUT', '/project/translations/1', { ok: false, error: 'Language not supported' }, 400);

    await showTranslations();
    await user.click(await findVisibleText('Hello'));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Language not supported')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('falls back to a generic message when the refusal carries no reason', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('PUT', '/project/translations/1', { ok: false }, 400);

    await showTranslations();
    await user.click(await findVisibleText('Hello'));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Failed to update translation')).toBeInTheDocument();
  });

  it('discards the edit on cancel without sending anything', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', oneRow());

    await showTranslations();
    await user.click(await findVisibleText('Hello'));
    const input = screen.getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'Discarded');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(requestsFor('PUT', '/project/translations/1')).toHaveLength(0);
    await expectVisibleText('Hello');
  });

  it('follows the row when it is replaced from outside the cell', async () => {
    // The cell keeps its text in state so a save shows immediately. That state has to be
    // adjusted when the row is replaced by something else — here the translate-all action.
    // Before the columns array was memoised, a remount hid the need for this; now nothing
    // forces one, so the cell has to follow the prop itself.
    const user = userEvent.setup();
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({
        translations: [aTranslation({ id: 1, fr: 'Bonjour', en: null })],
        primaryLanguage: 'fr',
        supportedLanguages: ['fr', 'en'],
        apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
      }),
    );
    mockRoute('POST', '/translate', {
      ok: true,
      data: { translation: aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello there' }) },
    });

    await showTranslations();
    await user.click(await screen.findByRole('button', { name: 'Translate to all languages' }));

    await expectVisibleText('Hello there');
  });

  it('shows a dash for a language with no translation yet', async () => {
    mockRoute('GET', '/project/translations', oneRow({ en: null }));

    await showTranslations();

    await expectVisibleText('-');
  });
});

describe('Translating a row to every language', () => {
  const untranslated = translationsPayload({
    translations: [aTranslation({ id: 1, fr: 'Bonjour', en: null })],
    primaryLanguage: 'fr',
    supportedLanguages: ['fr', 'en'],
    apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
  });

  it('offers the action only while the row has no translation at all', async () => {
    mockRoute('GET', '/project/translations', untranslated);

    await showTranslations();

    expect(await screen.findByRole('button', { name: 'Translate to all languages' })).toBeInTheDocument();
  });

  it('hides the action once any language is filled in', async () => {
    // The button costs Mistral tokens per click, so it must not appear on finished rows.
    mockRoute('GET', '/project/translations', oneRow());

    await showTranslations();
    await findVisibleText('Bonjour');

    expect(screen.queryByRole('button', { name: 'Translate to all languages' })).not.toBeInTheDocument();
  });

  it('sends the source text, the primary language and every target language', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', untranslated);
    mockRoute('POST', '/translate', { ok: true, data: { translation: null } });

    await showTranslations();
    await user.click(await screen.findByRole('button', { name: 'Translate to all languages' }));

    await waitFor(() => expect(requestsFor('POST', '/translate')).toHaveLength(1));
    const request = requestsFor('POST', '/translate')[0];
    expect(request.body).toMatchObject({
      key: 'Bonjour',
      primaryLanguage: 'fr',
      languages: ['fr', 'en'],
    });
    expect(request.headers['authorization']).toBe(`Bearer ${KEY}`);
  });

  it('replaces the row with what the API translated', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', untranslated);
    mockRoute('POST', '/translate', {
      ok: true,
      data: { translation: aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello there' }) },
    });

    await showTranslations();
    await user.click(await screen.findByRole('button', { name: 'Translate to all languages' }));

    await expectVisibleText('Hello there');
  });

  it('passes the row context along, so the wording suits where the string is used', async () => {
    const user = userEvent.setup();
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({
        translations: [aTranslation({ id: 1, fr: 'Bonjour', en: null, context: 'greeting banner' })],
        primaryLanguage: 'fr',
        supportedLanguages: ['fr', 'en'],
        apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
      }),
    );
    mockRoute('POST', '/translate', { ok: true, data: { translation: null } });

    await showTranslations();
    await user.click(await screen.findByRole('button', { name: 'Translate to all languages' }));

    await waitFor(() => expect(requestsFor('POST', '/translate')).toHaveLength(1));
    expect(requestsFor('POST', '/translate')[0].body).toMatchObject({ context: 'greeting banner' });
  });

  it('leaves the row alone when the API returns no translation', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', untranslated);
    mockRoute('POST', '/translate', { ok: false, error: 'Out of credit' }, 402);

    await showTranslations();
    await user.click(await screen.findByRole('button', { name: 'Translate to all languages' }));

    await waitFor(() => expect(requestsFor('POST', '/translate')).toHaveLength(1));
    await expectVisibleText('Bonjour');
  });
});

describe('Adding a translation', () => {
  async function openAddForm() {
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '+ New translation' }));
    return user;
  }

  it('sends the typed text as the new key', async () => {
    mockRoute('GET', '/project/translations', translationsPayload({ primaryLanguage: 'fr' }));
    mockRoute('POST', '/translate', {
      ok: true,
      data: { translation: aTranslation({ id: 9, fr: 'Au revoir', en: 'Goodbye' }) },
    });

    await showTranslations();
    const user = await openAddForm();
    await user.type(screen.getByLabelText(/Text \(FR\)/), 'Au revoir');
    await user.click(screen.getByRole('button', { name: 'Add Translation' }));

    await waitFor(() => expect(requestsFor('POST', '/translate')).toHaveLength(1));
    const request = requestsFor('POST', '/translate')[0];
    expect(request.body).toMatchObject({ key: 'Au revoir', primaryLanguage: 'fr' });
    expect(request.headers['authorization']).toBe(`Bearer ${KEY}`);
  });

  it('includes the context only when one was typed', async () => {
    mockRoute('GET', '/project/translations', translationsPayload({ primaryLanguage: 'fr' }));
    mockRoute('POST', '/translate', { ok: true, data: { translation: aTranslation({ id: 9 }) } });

    await showTranslations();
    const user = await openAddForm();
    await user.type(screen.getByLabelText(/Text \(FR\)/), 'Au revoir');
    await user.type(screen.getByLabelText(/Context/), '  farewell  ');
    await user.click(screen.getByRole('button', { name: 'Add Translation' }));

    await waitFor(() => expect(requestsFor('POST', '/translate')).toHaveLength(1));
    // Trimmed, so a stray space does not create a second distinct context.
    expect(requestsFor('POST', '/translate')[0].body).toMatchObject({ context: 'farewell' });
  });

  it('omits the context key entirely when the field is left blank', async () => {
    mockRoute('GET', '/project/translations', translationsPayload({ primaryLanguage: 'fr' }));
    mockRoute('POST', '/translate', { ok: true, data: { translation: aTranslation({ id: 9 }) } });

    await showTranslations();
    const user = await openAddForm();
    await user.type(screen.getByLabelText(/Text \(FR\)/), 'Au revoir');
    await user.click(screen.getByRole('button', { name: 'Add Translation' }));

    await waitFor(() => expect(requestsFor('POST', '/translate')).toHaveLength(1));
    expect(requestsFor('POST', '/translate')[0].body).not.toHaveProperty('context');
  });

  it('puts the new row at the top of the table and closes the form', async () => {
    mockRoute('GET', '/project/translations', translationsPayload({ primaryLanguage: 'fr' }));
    mockRoute('POST', '/translate', {
      ok: true,
      data: { translation: aTranslation({ id: 9, fr: 'Au revoir', en: 'Goodbye' }) },
    });

    await showTranslations();
    const user = await openAddForm();
    await user.type(screen.getByLabelText(/Text \(FR\)/), 'Au revoir');
    await user.click(screen.getByRole('button', { name: 'Add Translation' }));

    await expectVisibleText('Au revoir');
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Add New Translation' })).not.toBeInTheDocument(),
    );
  });

  it('keeps the form open and shows why when the API refuses', async () => {
    mockRoute('GET', '/project/translations', translationsPayload({ primaryLanguage: 'fr' }));
    mockRoute('POST', '/translate', { ok: false, error: 'This key already exists' }, 409);

    await showTranslations();
    const user = await openAddForm();
    await user.type(screen.getByLabelText(/Text \(FR\)/), 'Au revoir');
    await user.click(screen.getByRole('button', { name: 'Add Translation' }));

    expect(await screen.findByText('This key already exists')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Add New Translation' })).toBeInTheDocument();
  });

  it('disables the buttons while the translation is being created', async () => {
    const pending = deferred<unknown>();
    mockRoute('GET', '/project/translations', translationsPayload({ primaryLanguage: 'fr' }));
    mockRoute('POST', '/translate', () => pending.promise);

    await showTranslations();
    const user = await openAddForm();
    await user.type(screen.getByLabelText(/Text \(FR\)/), 'Au revoir');
    await user.click(screen.getByRole('button', { name: 'Add Translation' }));

    expect(await screen.findByRole('button', { name: 'Adding...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();

    pending.resolve({ ok: true, data: { translation: aTranslation({ id: 9 }) } });
  });

  it('closes the form on cancel without sending anything', async () => {
    mockRoute('GET', '/project/translations', translationsPayload({ primaryLanguage: 'fr' }));

    await showTranslations();
    const user = await openAddForm();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('heading', { name: 'Add New Translation' })).not.toBeInTheDocument();
    expect(requestsFor('POST', '/translate')).toHaveLength(0);
  });
});

describe('Managing the project team', () => {
  function withOwnerSignedIn() {
    useUser.setState({ user: { email: OWNER } as never });
  }

  async function openTeam() {
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Manage Team' }));
    return user;
  }

  it('loads the members against the project key', async () => {
    mockRoute('GET', '/project/translations', oneRow());

    await showTranslations();
    await findVisibleText('Bonjour');

    await waitFor(() => expect(requestsFor('GET', '/project/users').length).toBeGreaterThan(0));
    expect(requestsFor('GET', '/project/users')[0].headers['authorization']).toBe(`Bearer ${KEY}`);
  });

  it('marks the project owner', async () => {
    withOwnerSignedIn();
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/users', {
      ok: true,
      data: { users: [{ id: 'u1', email: OWNER }] },
    });

    await showTranslations();
    await openTeam();

    expect(await screen.findByText(OWNER)).toBeInTheDocument();
    expect(screen.getByText('(Owner)')).toBeInTheDocument();
  });

  it('marks the signed-in member as you, when they are not the owner', async () => {
    useUser.setState({ user: { email: 'member@example.com' } as never });
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/users', {
      ok: true,
      data: {
        users: [
          { id: 'u1', email: OWNER },
          { id: 'u2', email: 'member@example.com' },
        ],
      },
    });

    await showTranslations();
    await openTeam();

    expect(await screen.findByText('(You)')).toBeInTheDocument();
  });

  it('lets only the owner invite and remove people', async () => {
    // A non-owner seeing these controls would be an access-control bug on screen.
    useUser.setState({ user: { email: 'member@example.com' } as never });
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/users', {
      ok: true,
      data: {
        users: [
          { id: 'u1', email: OWNER },
          { id: 'u2', email: 'member@example.com' },
        ],
      },
    });

    await showTranslations();
    await openTeam();
    await screen.findByText(OWNER);

    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Add user email')).not.toBeInTheDocument();
  });

  it('never offers to remove the owner', async () => {
    withOwnerSignedIn();
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/users', {
      ok: true,
      data: { users: [{ id: 'u1', email: OWNER }] },
    });

    await showTranslations();
    await openTeam();
    await screen.findByText(OWNER);

    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
  });

  it('invites a member by email and reloads the list', async () => {
    withOwnerSignedIn();
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/users', { ok: true, data: { users: [{ id: 'u1', email: OWNER }] } });
    mockRoute('POST', '/project/add-user-to-project', { ok: true });

    await showTranslations();
    const user = await openTeam();
    await user.type(await screen.findByPlaceholderText('Add user email'), 'new@example.com');
    await user.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(requestsFor('POST', '/project/add-user-to-project')).toHaveLength(1));
    const request = requestsFor('POST', '/project/add-user-to-project')[0];
    expect(request.body).toEqual({ email: 'new@example.com' });
    expect(request.headers['authorization']).toBe(`Bearer ${KEY}`);
    // The list is refetched, so the new member shows without a page reload.
    await waitFor(() => expect(requestsFor('GET', '/project/users').length).toBeGreaterThan(1));
  });

  it('hands the owner a message to send when the invitee is new here', async () => {
    withOwnerSignedIn();
    const writeText = vi.fn().mockResolvedValue(undefined);
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/users', { ok: true, data: { users: [{ id: 'u1', email: OWNER }] } });
    mockRoute('POST', '/project/add-user-to-project', {
      ok: true,
      data: {
        invitation: {
          email: 'new@example.com',
          url: 'https://i18n.example.com/login?token=abc',
          message: 'Hello, here is your access: https://i18n.example.com/login?token=abc',
        },
      },
    });

    await showTranslations();
    const user = await openTeam();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await user.type(await screen.findByPlaceholderText('Add user email'), 'new@example.com');
    await user.click(screen.getByRole('button', { name: 'Add' }));

    // The product sends no email: the message is shown, ready to copy.
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('Send this to new@example.com');
    expect(status).toHaveTextContent('https://i18n.example.com/login?token=abc');
    await user.click(within(status).getByRole('button', { name: /copy the message/i }));
    expect(writeText).toHaveBeenCalledWith(
      'Hello, here is your access: https://i18n.example.com/login?token=abc',
    );
    // and the field is cleared for the next one
    expect(screen.getByPlaceholderText('Add user email')).toHaveValue('');
  });

  it('says so when the invitee already has an account', async () => {
    withOwnerSignedIn();
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/users', { ok: true, data: { users: [{ id: 'u1', email: OWNER }] } });
    mockRoute('POST', '/project/add-user-to-project', { ok: true, data: { invitation: null } });

    await showTranslations();
    const user = await openTeam();
    await user.type(await screen.findByPlaceholderText('Add user email'), 'old@example.com');
    await user.click(screen.getByRole('button', { name: 'Add' }));

    expect(await screen.findByRole('status')).toHaveTextContent('old@example.com already has an account');
  });

  it('lets an admin of the instance manage the team of any project', async () => {
    useUser.setState({ user: { email: 'admin@example.com', is_admin: true } });
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/users', {
      ok: true,
      data: {
        users: [
          { id: 'u1', email: OWNER },
          { id: 'u2', email: 'member@example.com' },
        ],
      },
    });

    await showTranslations();
    await openTeam();

    expect(await screen.findByPlaceholderText('Add user email')).toBeInTheDocument();
    // The owner cannot be removed; the member can.
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(1);
  });

  it('refuses an empty invitation rather than posting a blank email', async () => {
    withOwnerSignedIn();
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/users', { ok: true, data: { users: [{ id: 'u1', email: OWNER }] } });

    await showTranslations();
    const user = await openTeam();
    await screen.findByPlaceholderText('Add user email');
    await user.click(screen.getByRole('button', { name: 'Add' }));

    expect(await screen.findByText('Email cannot be empty.')).toBeInTheDocument();
    expect(requestsFor('POST', '/project/add-user-to-project')).toHaveLength(0);
  });

  it('reports why an invitation was refused', async () => {
    withOwnerSignedIn();
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/users', { ok: true, data: { users: [{ id: 'u1', email: OWNER }] } });
    mockRoute('POST', '/project/add-user-to-project', { ok: false, error: 'No such user' }, 404);

    await showTranslations();
    const user = await openTeam();
    await user.type(await screen.findByPlaceholderText('Add user email'), 'ghost@example.com');
    await user.click(screen.getByRole('button', { name: 'Add' }));

    expect(await screen.findByText('No such user')).toBeInTheDocument();
  });

  it('removes a member after the owner confirms', async () => {
    withOwnerSignedIn();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/users', {
      ok: true,
      data: {
        users: [
          { id: 'u1', email: OWNER },
          { id: 'u2', email: 'member@example.com' },
        ],
      },
    });
    mockRoute('POST', '/project/remove-user-from-project', { ok: true });

    await showTranslations();
    const user = await openTeam();
    await user.click(await screen.findByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(requestsFor('POST', '/project/remove-user-from-project')).toHaveLength(1));
    expect(requestsFor('POST', '/project/remove-user-from-project')[0].body).toEqual({
      email: 'member@example.com',
    });
    await waitFor(() => expect(screen.queryByText('member@example.com')).not.toBeInTheDocument());
  });

  it('does nothing when the owner declines the confirmation', async () => {
    withOwnerSignedIn();
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/users', {
      ok: true,
      data: {
        users: [
          { id: 'u1', email: OWNER },
          { id: 'u2', email: 'member@example.com' },
        ],
      },
    });

    await showTranslations();
    const user = await openTeam();
    await user.click(await screen.findByRole('button', { name: 'Remove' }));

    expect(requestsFor('POST', '/project/remove-user-from-project')).toHaveLength(0);
    expect(screen.getByText('member@example.com')).toBeInTheDocument();
  });

  it('keeps the member listed and says why when the removal is refused', async () => {
    withOwnerSignedIn();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/users', {
      ok: true,
      data: {
        users: [
          { id: 'u1', email: OWNER },
          { id: 'u2', email: 'member@example.com' },
        ],
      },
    });
    mockRoute('POST', '/project/remove-user-from-project', { ok: false, error: 'Not allowed' }, 403);

    await showTranslations();
    const user = await openTeam();
    await user.click(await screen.findByRole('button', { name: 'Remove' }));

    expect(await screen.findByText('Not allowed')).toBeInTheDocument();
    expect(screen.getByText('member@example.com')).toBeInTheDocument();
  });

  it('reports a failure to load the team', async () => {
    withOwnerSignedIn();
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/users', { ok: false, error: 'Project not found' }, 404);

    await showTranslations();
    await openTeam();

    expect(await screen.findByText('Project not found')).toBeInTheDocument();
  });

  it('says so when the project has no members', async () => {
    withOwnerSignedIn();
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/users', { ok: true, data: { users: [] } });

    await showTranslations();
    await openTeam();

    expect(await screen.findByText('No users found for this project.')).toBeInTheDocument();
  });

  it('closes on the close button', async () => {
    withOwnerSignedIn();
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/users', { ok: true, data: { users: [{ id: 'u1', email: OWNER }] } });

    await showTranslations();
    const user = await openTeam();
    await user.click(await screen.findByRole('button', { name: 'Close modal' }));

    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Team' })).not.toBeInTheDocument());
  });
});

describe('Deleting a translation', () => {
  it('keeps the row and says why when the delete is refused', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('DELETE', '/project/translations/1', { ok: false, error: 'Row is locked' }, 409);

    await showTranslations();
    await findVisibleText('Bonjour');
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('button', { name: 'Delete translation' }));

    expect(await screen.findByText('Row is locked')).toBeInTheDocument();
  });

  it('falls back to a generic message when the refusal carries no reason', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('DELETE', '/project/translations/1', { ok: false }, 409);

    await showTranslations();
    await findVisibleText('Bonjour');
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('button', { name: 'Delete translation' }));

    expect(await screen.findByText('Failed to delete translation')).toBeInTheDocument();
  });
});

describe('Exporting translations as JSON', () => {
  it('downloads the export with the project key as the bearer token', async () => {
    const user = userEvent.setup();
    let capturedHref = '';
    let capturedDownload = '';
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      capturedHref = this.href;
      capturedDownload = this.download;
    });
    URL.createObjectURL = vi.fn(() => 'blob:mock-url');
    URL.revokeObjectURL = vi.fn();
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/translations/export', {
      exported_at: '2026-09-04T00:00:00.000Z',
      primary_language: 'fr',
      languages: ['fr', 'en'],
      translations: [],
    });

    await showTranslations();
    await findVisibleText('Bonjour');
    await user.click(screen.getByRole('button', { name: 'Export JSON' }));

    await waitFor(() => expect(requestsFor('GET', '/project/translations/export')).toHaveLength(1));
    expect(requestsFor('GET', '/project/translations/export')[0].headers['authorization']).toBe(
      `Bearer ${KEY}`,
    );
    // The API sets `Content-Disposition`, which the mocked fetch above does not carry — this
    // is the fallback name the handler builds itself when that header is absent.
    expect(capturedHref).toBe('blob:mock-url');
    expect(capturedDownload).toBe('Alpha-translations.json');
  });

  it('shows the reason the API gave when the export is refused', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/translations/export', { ok: false, error: 'Project not found' }, 400);

    await showTranslations();
    await findVisibleText('Bonjour');
    await user.click(screen.getByRole('button', { name: 'Export JSON' }));

    expect(await screen.findByText('Project not found')).toBeInTheDocument();
  });
});

describe('Searching within a language column', () => {
  const twoRows = translationsPayload({
    translations: [
      aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello' }),
      aTranslation({ id: 2, fr: 'Au revoir', en: 'Goodbye' }),
    ],
    primaryLanguage: 'fr',
    supportedLanguages: ['fr', 'en'],
    apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
  });

  it('reveals a search box for the column', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', twoRows);

    await showTranslations();
    await findVisibleText('Bonjour');
    const frenchHeader = (await screen.findByText('French')).closest('div')!.parentElement!;
    await user.click(within(frenchHeader).getByRole('button'));

    expect(screen.getByPlaceholderText('Search')).toBeInTheDocument();
  });

  it('narrows the table to the matching rows', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', twoRows);

    await showTranslations();
    await findVisibleText('Bonjour');
    const frenchHeader = (await screen.findByText('French')).closest('div')!.parentElement!;
    await user.click(within(frenchHeader).getByRole('button'));

    await user.type(screen.getByPlaceholderText('Search'), 'Bonjour');

    await expectNoVisibleText('Au revoir');
    expect(visibleText('Bonjour')).toBeInTheDocument();
  });

  it('keeps every character the user types', async () => {
    // The regression guard on the columns array. `useReactTable` needs a stable `columns`
    // reference; when it was rebuilt each render this input remounted on every keystroke
    // and "Bonj" arrived as "Bn". If this goes red, check that `tableColumns` is still
    // memoised and that search state still travels through the table's `meta`.
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', twoRows);

    await showTranslations();
    await findVisibleText('Bonjour');
    const frenchHeader = (await screen.findByText('French')).closest('div')!.parentElement!;
    await user.click(within(frenchHeader).getByRole('button'));
    await user.type(screen.getByPlaceholderText('Search'), 'Bonj');

    expect(screen.getByPlaceholderText('Search')).toHaveValue('Bonj');
  });
});

describe('Jumping to a letter', () => {
  it('complains when no translation starts with that letter', async () => {
    const user = userEvent.setup();
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
    mockRoute('GET', '/project/translations', oneRow());

    await showTranslations();
    await findVisibleText('Bonjour');
    await user.click(screen.getByRole('button', { name: 'Scroll to letter Z' }));

    expect(alert).toHaveBeenCalledWith('No translations found starting with the letter "Z".');
  });

  it('scrolls to the first row that starts with the letter', async () => {
    const user = userEvent.setup();
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    mockRoute('GET', '/project/translations', oneRow());

    await showTranslations();
    await findVisibleText('Bonjour');
    await user.click(screen.getByRole('button', { name: 'Scroll to letter B' }));

    expect(scrollIntoView).toHaveBeenCalled();
  });

  it('matches the letter regardless of case', async () => {
    const user = userEvent.setup();
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({
        translations: [aTranslation({ id: 1, fr: 'bonjour', en: 'hello' })],
        primaryLanguage: 'fr',
        supportedLanguages: ['fr', 'en'],
        apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
      }),
    );

    await showTranslations();
    await findVisibleText('bonjour');
    await user.click(screen.getByRole('button', { name: 'Scroll to letter B' }));

    expect(alert).not.toHaveBeenCalled();
    expect(scrollIntoView).toHaveBeenCalled();
  });

  it('is not offered before any translation has loaded', async () => {
    mockRoute('GET', '/project/translations', translationsPayload({ translations: [] }));

    await showTranslations();
    await screen.findByText(/0 translations/);

    expect(screen.queryByRole('button', { name: 'Scroll to letter A' })).not.toBeInTheDocument();
  });
});

describe('Searching a non-primary column', () => {
  const twoRowsB = translationsPayload({
    translations: [
      aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello' }),
      aTranslation({ id: 2, fr: 'Au revoir', en: 'Goodbye' }),
    ],
    primaryLanguage: 'fr',
    supportedLanguages: ['fr', 'en'],
    apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
  });

  async function openSearchOn(columnTitle: string) {
    const user = userEvent.setup();
    const header = (await screen.findByText(columnTitle)).closest('div')!.parentElement!;
    await user.click(within(header).getByRole('button'));
    return user;
  }

  it('filters on a translated column, not only on the source one', async () => {
    // The primary column and the other languages are built by different code paths, so
    // searching English exercises a handler that searching French does not.
    mockRoute('GET', '/project/translations', twoRowsB);

    await showTranslations();
    await findVisibleText('Bonjour');
    const user = await openSearchOn('English');
    await user.type(screen.getByPlaceholderText('Search'), 'Goodbye');

    await expectNoVisibleText('Bonjour');
    expect(visibleText('Au revoir')).toBeInTheDocument();
  });

  it('puts the search box away again when it is dismissed', async () => {
    mockRoute('GET', '/project/translations', twoRowsB);

    await showTranslations();
    await findVisibleText('Bonjour');
    const user = await openSearchOn('English');
    expect(screen.getByPlaceholderText('Search')).toBeInTheDocument();

    const header = (await screen.findByText('English')).closest('div')!.parentElement!;
    await user.click(within(header).getByRole('button'));

    await waitFor(() => expect(screen.queryByPlaceholderText('Search')).not.toBeInTheDocument());
  });

  it('shows one search box at a time', async () => {
    mockRoute('GET', '/project/translations', twoRowsB);

    await showTranslations();
    await findVisibleText('Bonjour');
    await openSearchOn('French');
    await openSearchOn('English');

    expect(screen.getAllByPlaceholderText('Search')).toHaveLength(1);
  });
});

describe('Guards on the add-translation form', () => {
  async function openAddFormB() {
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '+ New translation' }));
    return user;
  }

  it('refuses text that is only whitespace', async () => {
    // `required` lets a space through, so the component has to check for itself.
    mockRoute('GET', '/project/translations', translationsPayload({ primaryLanguage: 'fr' }));

    await showTranslations();
    const user = await openAddFormB();
    await user.type(screen.getByLabelText(/Text \(FR\)/), '   ');
    await user.click(screen.getByRole('button', { name: 'Add Translation' }));

    expect(await screen.findByText('Text for the primary language cannot be empty.')).toBeInTheDocument();
    expect(requestsFor('POST', '/translate')).toHaveLength(0);
  });

  it('explains a refusal that carries no message of its own', async () => {
    mockRoute('GET', '/project/translations', translationsPayload({ primaryLanguage: 'fr' }));
    mockRoute('POST', '/translate', { ok: false }, 500);

    await showTranslations();
    const user = await openAddFormB();
    await user.type(screen.getByLabelText(/Text \(FR\)/), 'Au revoir');
    await user.click(screen.getByRole('button', { name: 'Add Translation' }));

    expect(await screen.findByText(/Failed to add translation/)).toBeInTheDocument();
  });

  it('explains a response that is accepted but carries no translation', async () => {
    mockRoute('GET', '/project/translations', translationsPayload({ primaryLanguage: 'fr' }));
    mockRoute('POST', '/translate', { ok: true, data: {} });

    await showTranslations();
    const user = await openAddFormB();
    await user.type(screen.getByLabelText(/Text \(FR\)/), 'Au revoir');
    await user.click(screen.getByRole('button', { name: 'Add Translation' }));

    expect(await screen.findByText(/Failed to add translation/)).toBeInTheDocument();
  });
});

describe('Dismissing overlays by clicking away', () => {
  it('closes the row action menu when the user clicks elsewhere', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', oneRow());

    await showTranslations();
    await findVisibleText('Bonjour');
    await user.click(screen.getByRole('button', { name: 'Actions' }));

    // The menu is never unmounted, only faded out with `opacity-0 pointer-events-none`,
    // so the assertion is on its visibility rather than its presence. Worth knowing: the
    // Delete button stays in the accessibility tree and focusable while "closed".
    const menu = screen.getByRole('button', { name: 'Delete translation' }).parentElement!;
    expect(menu.className).toContain('opacity-100');

    await user.click(document.body);

    await waitFor(() => expect(menu.className).toContain('opacity-0'));
  });

  it('closes the team modal when the user clicks outside it', async () => {
    const user = userEvent.setup();
    useUser.setState({ user: { email: OWNER } as never });
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/users', { ok: true, data: { users: [{ id: 'u1', email: OWNER }] } });

    await showTranslations();
    await user.click(await screen.findByRole('button', { name: 'Manage Team' }));
    expect(await screen.findByRole('heading', { name: 'Team' })).toBeInTheDocument();

    await user.click(document.body);

    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Team' })).not.toBeInTheDocument());
  });
});

describe('Choosing the project languages', () => {
  /** What GET /project/languages answers. The modal reads it, never the table payload. */
  const languagesPayload = (over = {}) => ({
    ok: true,
    data: { primaryLanguage: 'fr', supportedLanguages: ['fr', 'en'], canChangePrimary: false, ...over },
  });

  /** The languages panel, so an assertion never picks up the table behind it. */
  const panel = () => within(screen.getByRole('dialog'));

  async function openLanguages() {
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Languages' }));
    await screen.findByRole('dialog');
    await waitFor(() => expect(panel().getByLabelText('Primary language')).toBeInTheDocument());
    return user;
  }

  it('checks the languages the project already supports, and nothing else', async () => {
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/languages', languagesPayload());

    await showTranslations();
    await openLanguages();

    expect(panel().getByRole('checkbox', { name: 'English en' })).toBeChecked();
    expect(panel().getByRole('checkbox', { name: 'Spanish es' })).not.toBeChecked();
  });

  /**
   * The primary language is what every row is written in, and POST /translate 400s a client
   * whose primaryLanguage disagrees with the stored one. Once a translation exists it is
   * shown, never offered.
   */
  it('freezes the primary language when the project already has a translation', async () => {
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/languages', languagesPayload({ canChangePrimary: false }));

    await showTranslations();
    await openLanguages();

    const select = panel().getByLabelText('Primary language');
    expect(select).toHaveValue('fr');
    expect(select).toBeDisabled();
    expect(panel().queryByRole('checkbox', { name: 'French fr' })).not.toBeInTheDocument();
  });

  it('lets an empty project pick its primary language, and drops it from the targets', async () => {
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/languages', languagesPayload({ canChangePrimary: true }));

    await showTranslations();
    const user = await openLanguages();
    await user.selectOptions(panel().getByLabelText('Primary language'), 'de');

    expect(panel().queryByRole('checkbox', { name: 'German de' })).not.toBeInTheDocument();
    expect(panel().getByRole('checkbox', { name: 'French fr' })).toBeInTheDocument();
  });

  it('saves the primary language and the list against the project key', async () => {
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/languages', languagesPayload({ canChangePrimary: true }));
    mockRoute('PUT', '/project/languages', languagesPayload({ supportedLanguages: ['en', 'de'] }));

    await showTranslations();
    const user = await openLanguages();
    await user.click(panel().getByRole('checkbox', { name: 'German de' }));
    await user.click(panel().getByRole('button', { name: 'Save languages' }));

    await waitFor(() => expect(requestsFor('PUT', '/project/languages')).toHaveLength(1));
    const sent = requestsFor('PUT', '/project/languages')[0];
    expect(sent.headers['authorization']).toBe(`Bearer ${KEY}`);
    // `fr` is the primary language, so it never travels among the targets, even though the
    // stored list held it.
    expect(sent.body).toEqual({ primaryLanguage: 'fr', languages: ['en', 'de'] });
  });

  /**
   * The primary language decides which rows the list contains at all — GET
   * /project/translations filters on `source_lang`. A local merge would leave the table
   * showing the old language's rows.
   */
  it('reloads the translations once the save succeeds', async () => {
    // The server is the authority on what a save produced, so the table is re-read rather
    // than patched: this stub answers with the new list only after the PUT lands.
    let stored = ['fr', 'en'];
    mockRoute('GET', '/project/translations', () =>
      translationsPayload({
        translations: [aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello' })],
        primaryLanguage: 'fr',
        supportedLanguages: stored,
        apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
      }),
    );
    mockRoute('GET', '/project/languages', languagesPayload({ canChangePrimary: true }));
    mockRoute('PUT', '/project/languages', () => {
      stored = ['fr', 'en', 'de'];
      return languagesPayload({ supportedLanguages: ['en', 'de'] });
    });

    await showTranslations();
    const user = await openLanguages();
    await user.click(panel().getByRole('checkbox', { name: 'German de' }));
    await user.click(panel().getByRole('button', { name: 'Save languages' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(requestsFor('GET', '/project/translations')).toHaveLength(2));
    await expectVisibleText('German');
  });

  it('keeps the panel open and shows the error when the save is refused', async () => {
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/languages', languagesPayload({ canChangePrimary: true }));
    mockRoute('PUT', '/project/languages', {
      ok: false,
      error: 'The primary language cannot be changed once the project has translations.',
    });

    await showTranslations();
    const user = await openLanguages();
    await user.click(panel().getByRole('checkbox', { name: 'German de' }));
    await user.click(panel().getByRole('button', { name: 'Save languages' }));

    await expectVisibleText('The primary language cannot be changed once the project has translations.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('ticks every language at once, and unticks them all on a second click', async () => {
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/languages', languagesPayload());

    await showTranslations();
    const user = await openLanguages();
    await user.click(panel().getByLabelText('Select every language'));

    // 48 languages, minus the primary one, which is not one of the checkboxes.
    await expectVisibleText('47 languages selected');
    expect(panel().getByRole('checkbox', { name: 'Spanish es' })).toBeChecked();

    await user.click(panel().getByLabelText('Select every language'));
    await expectVisibleText('0 languages selected');
  });

  it('saves every language when select-all is used', async () => {
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/languages', languagesPayload());
    mockRoute('PUT', '/project/languages', languagesPayload());

    await showTranslations();
    const user = await openLanguages();
    await user.click(panel().getByLabelText('Select every language'));
    await user.click(panel().getByRole('button', { name: 'Save languages' }));

    await waitFor(() => expect(requestsFor('PUT', '/project/languages')).toHaveLength(1));
    const sent = requestsFor('PUT', '/project/languages')[0].body as { languages: string[] };
    expect(sent.languages).toHaveLength(47);
    expect(sent.languages).not.toContain('fr');
  });

  it('shows select-all as half-way when only some languages are ticked', async () => {
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/languages', languagesPayload());

    await showTranslations();
    await openLanguages();

    const selectAll = panel().getByLabelText('Select every language') as HTMLInputElement;
    expect(selectAll.checked).toBe(false);
    expect(selectAll.indeterminate).toBe(true);
  });

  it('re-reads the stored languages when the panel is reopened, dropping the draft', async () => {
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/languages', languagesPayload());

    await showTranslations();
    const user = await openLanguages();
    await user.click(panel().getByRole('checkbox', { name: 'English en' }));
    await user.click(panel().getByRole('button', { name: 'Cancel' }));

    await openLanguages();
    expect(panel().getByRole('checkbox', { name: 'English en' })).toBeChecked();
    expect(requestsFor('GET', '/project/languages')).toHaveLength(2);
  });

  it('explains a failure to load the languages instead of showing an empty form', async () => {
    mockRoute('GET', '/project/translations', oneRow());
    mockRoute('GET', '/project/languages', { ok: false, error: 'Project not found' });

    const user = userEvent.setup();
    await showTranslations();
    await user.click(await screen.findByRole('button', { name: 'Languages' }));

    await expectVisibleText('Project not found');
    expect(panel().queryByLabelText('Primary language')).not.toBeInTheDocument();
  });
});

describe('Long text in a cell', () => {
  /**
   * `TruncatedText` decides whether to truncate by comparing a measured `scrollHeight`
   * against `lineHeight * maxLines`. jsdom reports 0 for both, so without these stubs the
   * "Show more" control never appears and its handler is unreachable from a test.
   */
  function pretendTextOverflows() {
    // Delegates to the real implementation and overrides only `lineHeight`: a bare object
    // breaks everything else that calls `getPropertyValue` on the result.
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const style = real(element as Element, pseudo);
      return new Proxy(style, {
        get: (target, property) =>
          property === 'lineHeight'
            ? '20px'
            : Reflect.get(target, property) instanceof Function
              ? Reflect.get(target, property).bind(target)
              : Reflect.get(target, property),
      });
    });
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500);
  }

  it('offers to expand text that does not fit', async () => {
    pretendTextOverflows();
    mockRoute('GET', '/project/translations', oneRow({ fr: 'Un texte très long' }));

    await showTranslations();

    expect((await screen.findAllByRole('button', { name: 'Show more' }))[0]).toBeInTheDocument();
  });

  it('expands and collapses without opening the cell editor', async () => {
    // The handler calls `stopPropagation`, so expanding a translated cell must not also
    // switch it into edit mode.
    const user = userEvent.setup();
    pretendTextOverflows();
    mockRoute('GET', '/project/translations', oneRow({ fr: 'Un texte très long' }));

    await showTranslations();
    await user.click((await screen.findAllByRole('button', { name: 'Show more' }))[0]);

    expect((await screen.findAllByRole('button', { name: 'Show less' }))[0]).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: 'Show less' })[0]);
    expect((await screen.findAllByRole('button', { name: 'Show more' }))[0]).toBeInTheDocument();
  });
});

describe('Jumping to a letter that is filtered out of the table', () => {
  it('says it cannot scroll when the matching row is hidden by a column search', async () => {
    // `handleLetterClick` searches the pre-table list, so it can find a row the table is
    // no longer showing. It then fails to locate the element and says so rather than
    // scrolling nowhere.
    const user = userEvent.setup();
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({
        translations: [
          aTranslation({ id: 1, fr: 'Bonjour', en: 'Hello' }),
          aTranslation({ id: 2, fr: 'Zebre', en: 'Zebra' }),
        ],
        primaryLanguage: 'fr',
        supportedLanguages: ['fr', 'en'],
        apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
      }),
    );

    await showTranslations();
    await findVisibleText('Zebre');

    const header = (await screen.findByText('French')).closest('div')!.parentElement!;
    await user.click(within(header).getByRole('button'));
    await user.type(screen.getByPlaceholderText('Search'), 'Bonjour');
    await expectNoVisibleText('Zebre');

    await user.click(screen.getByRole('button', { name: 'Scroll to letter Z' }));

    expect(alert).toHaveBeenCalledWith('Could not scroll to item. It might not be visible.');
  });
});

// Not covered on purpose: `handleLetterClick`'s change-page branch and the Previous/Next
// buttons only run past the 1000-row page size. Rendering 1001 rows in jsdom takes about
// 50 seconds per test, against a whole-suite time of ten. Two edge branches in a component
// that is due to be rewritten for TanStack Start are not worth a hundredfold slowdown.

describe('a plural / select cell (ICU message)', () => {
  const RU =
    '{count, plural, one {{count} товар} few {{count} товара} many {{count} товаров} other {{count} товара}}';

  function pluralRow() {
    return translationsPayload({
      translations: [
        aTranslation({
          id: 1,
          fr: '{count, plural, one {{count} article} many {{count} articles} other {{count} articles}}',
          en: '{count, plural, one {{count} item} other {{count} items}}',
        }),
      ],
      primaryLanguage: 'fr',
      supportedLanguages: ['fr', 'en'],
      apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
    });
  }

  it('shows one line per form instead of the raw message', async () => {
    mockRoute('GET', '/project/translations', pluralRow());
    await showTranslations();
    expect(await findVisibleText('{count} item')).toBeInTheDocument();
    expect(await findVisibleText('{count} items')).toBeInTheDocument();
    expect(screen.queryByText(/count, plural/)).not.toBeInTheDocument();
  });

  it('edits one form and saves the whole message back', async () => {
    const user = userEvent.setup();
    mockRoute('GET', '/project/translations', pluralRow());
    mockRoute('PUT', '/project/translations/1', { ok: true });

    await showTranslations();
    await user.click(await findVisibleText('{count} items'));
    const one = screen.getByRole('textbox', { name: 'one (singular) form' });
    expect(one).toHaveValue('{count} item');
    expect(screen.getByRole('textbox', { name: 'other (plural) form' })).toHaveValue('{count} items');
    await user.clear(one);
    await user.type(one, 'One item');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(requestsFor('PUT', '/project/translations/1')).toHaveLength(1));
    expect(requestsFor('PUT', '/project/translations/1')[0].body).toEqual({
      language: 'en',
      value: '{count, plural, one {One item} other {{count} items}}',
    });
    expect(await findVisibleText('One item')).toBeInTheDocument();
  });

  it('keeps a message it cannot split as a plain text cell', async () => {
    const user = userEvent.setup();
    const nested =
      '{gender, select, female {{count, plural, one {a} other {b}}} other {{count, plural, one {a} other {b}}}}';
    mockRoute(
      'GET',
      '/project/translations',
      translationsPayload({
        translations: [aTranslation({ id: 1, fr: 'Bonjour', en: nested })],
        primaryLanguage: 'fr',
        supportedLanguages: ['fr', 'en'],
        apiKeyInfos: aProject({ app_name: 'Alpha', key: KEY, email: OWNER }),
      }),
    );
    await showTranslations();
    await user.click(await findVisibleText(nested));
    expect(screen.getByRole('textbox')).toHaveValue(nested);
    void RU;
  });
});
