import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ActivatedKey from '@app/pages/ActivatedKey';
import { renderRoute } from '@app/__tests__/helpers/render';
import { mockRoute, requestsFor } from '@app/__tests__/helpers/http';

async function showKeyPage(key = 'key-alpha') {
  return await renderRoute(<ActivatedKey />, { url: `/key/${key}`, pattern: '/key/:key' });
}

/** What GET /project/languages answers. The screen asks for it as soon as it mounts. */
const languagesPayload = (over = {}) => ({
  ok: true,
  data: { primaryLanguage: null, supportedLanguages: [], canChangePrimary: true, ...over },
});

beforeEach(() => {
  mockRoute('GET', '/project/languages', languagesPayload());
});

describe('ActivatedKey screen', () => {
  it('welcomes the user and shows the key from the URL', async () => {
    await showKeyPage('key-alpha');

    expect(screen.getByRole('heading', { name: /Welcome to i18n-keyless/ })).toBeInTheDocument();
    expect(screen.getByText(/Your API key is: key-alpha/)).toBeInTheDocument();
  });

  it('sends the user to the documentation with their key already filled in', async () => {
    await showKeyPage('key-alpha');

    const docsLinks = screen.getAllByRole('link', { name: /docs\.i18n-keyless\.com\/docs\/quick-setup/ });
    expect(docsLinks.length).toBeGreaterThan(0);
    for (const link of docsLinks) {
      expect(link).toHaveAttribute('href', 'https://docs.i18n-keyless.com/docs/quick-setup?apiKey=key-alpha');
    }
  });

  it('opens the documentation in a new tab without leaking the referrer', async () => {
    await showKeyPage();

    const link = screen.getAllByRole('link', { name: /docs\.i18n-keyless\.com\/docs\/quick-setup/ })[0];
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
  });

  it('offers an install command for each package manager', async () => {
    await showKeyPage();

    for (const command of [
      'npm install i18n-keyless-react',
      'bun install i18n-keyless-react',
      'pnpm install i18n-keyless-react',
      'yarn add i18n-keyless-react',
    ]) {
      expect(screen.getByText(command)).toBeInTheDocument();
    }
  });

  it('puts the real key into the copy-paste setup snippet', async () => {
    // The snippet is the first thing a new user pastes into their app. A placeholder here
    // rather than their key is a silent failure: the SDK 401s at runtime, not at setup.
    await showKeyPage('key-alpha');

    // The AI prompt carries the key too, hence getAllByText.
    expect(screen.getAllByText(/API_KEY: "key-alpha"/).length).toBeGreaterThan(0);
  });

  it('copies a command to the clipboard and confirms it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    // Installed after `setup()` on purpose: userEvent puts its own clipboard stub on
    // navigator during setup, and defining this first would simply be overwritten.
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await showKeyPage();

    await user.click(screen.getAllByRole('button', { name: 'Copy' })[0]);

    expect(writeText).toHaveBeenCalledWith('npm install i18n-keyless-react');
    expect(await screen.findByText('Copied!')).toBeInTheDocument();
  });

  it('leads with an AI prompt that already carries the key and the docs for the assistant', async () => {
    // The prompt is the fastest install path: it must be self-sufficient, so a placeholder
    // key or a missing llms.txt pointer would send the assistant guessing.
    await showKeyPage('key-alpha');

    const prompt = screen.getByRole('region', { name: /Install with AI/ });
    expect(prompt).toHaveTextContent('key-alpha');
    expect(prompt).toHaveTextContent('https://docs.i18n-keyless.com/llms.txt');
  });

  it('copies the whole AI prompt in one click', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await showKeyPage('key-alpha');

    await user.click(screen.getByRole('button', { name: /Copy the AI prompt/ }));

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toContain('key-alpha');
    expect(writeText.mock.calls[0][0]).toContain('npm install i18n-keyless-react');
    expect(await screen.findByText(/Prompt copied/)).toBeInTheDocument();
  });

  /**
   * This is the first screen of the product. Nothing else on it is right until the project
   * knows which language the user writes in — the setup snippet below included.
   */
  it('asks for the languages as soon as the user lands', async () => {
    await showKeyPage('key-alpha');

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Languages' })).toBeInTheDocument();
    await waitFor(() => expect(requestsFor('GET', '/project/languages')).toHaveLength(1));
    expect(requestsFor('GET', '/project/languages')[0].headers['authorization']).toBe('Bearer key-alpha');
  });

  it('lets a brand new project choose the language it is written in', async () => {
    await showKeyPage('key-alpha');

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByLabelText('Primary language')).toBeEnabled());
    expect(within(dialog).getByLabelText('Primary language')).toHaveValue('');
  });

  it('writes the chosen languages into the setup snippet', async () => {
    // A snippet that contradicts the choice the user just made is worse than a generic one:
    // it silently ships the wrong primary language.
    mockRoute(
      'PUT',
      '/project/languages',
      languagesPayload({
        primaryLanguage: 'fr',
        supportedLanguages: ['en', 'es'],
        canChangePrimary: true,
      }),
    );
    const user = userEvent.setup();
    await showKeyPage('key-alpha');

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByLabelText('Primary language')).toBeEnabled());
    await user.selectOptions(within(dialog).getByLabelText('Primary language'), 'fr');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Spanish es' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save languages' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(requestsFor('PUT', '/project/languages')[0].body).toEqual({
      primaryLanguage: 'fr',
      languages: ['es'],
    });
    // Both the hand snippet and the AI prompt carry it: either one pasted on its own must
    // set up the project the user just configured.
    expect(screen.getAllByText(/primary: "fr"/)).toHaveLength(2);
    expect(screen.getAllByText(/supported: \["fr","en","es"\]/)).toHaveLength(2);
    expect(screen.getByRole('region', { name: /Install with AI/ })).toHaveTextContent('primary: "fr"');
  });

  it('can be reopened from the page after it is dismissed', async () => {
    const user = userEvent.setup();
    await showKeyPage('key-alpha');

    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Choose my languages' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('adapts the prompt to the platform the user picks', async () => {
    const user = userEvent.setup();
    await showKeyPage('key-alpha');

    await user.click(screen.getByRole('tab', { name: 'Node.js' }));

    const prompt = screen.getByRole('region', { name: /Install with AI/ });
    expect(prompt).toHaveTextContent('npm install i18n-keyless-node');
    expect(prompt).not.toHaveTextContent('npm install i18n-keyless-react');
  });

  it('links back to the dashboard and to the translations of the project', async () => {
    await showKeyPage('key-alpha');

    expect(await screen.findByRole('link', { name: /dashboard/i })).toHaveAttribute('href', '/dashboard');
    expect(screen.getByRole('link', { name: /translations/i })).toHaveAttribute(
      'href',
      '/translations/key-alpha',
    );
  });
});
