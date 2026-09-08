import { afterEach, describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { Header } from '@app/components/header';
import { renderRoute } from '@app/__tests__/helpers/render';
import { usePageTitle } from '@app/zustand/page-title';

afterEach(() => usePageTitle.getState().setTitle(''));

/**
 * The top bar. Docs and the agent setup sit there because neither belongs to a project:
 * the MCP card names no project and carries no key, so it is not a button on a project
 * page (see pages/AgentSetup.tsx).
 */
describe('Header', () => {
  it('links to the agent setup next to Docs', async () => {
    await renderRoute(<Header />, { url: '/dashboard' });

    const nav = screen.getByRole('navigation');
    const links = within(nav)
      .getAllByRole('link')
      .map((link) => link.textContent);
    expect(links.slice(0, 2)).toEqual(['Docs', 'Agent setup']);
    expect(within(nav).getByRole('link', { name: 'Agent setup' })).toHaveAttribute('href', '/agent');
  });

  it('shows the title the current page publishes', async () => {
    usePageTitle.getState().setTitle('Translations - Alpha');

    await renderRoute(<Header />, { url: '/translations/key-alpha', pattern: '/translations/:key' });

    expect(screen.getByRole('heading', { name: 'Translations - Alpha' })).toBeInTheDocument();
  });

  it('shows no title on a page that publishes none', async () => {
    await renderRoute(<Header />, { url: '/dashboard' });

    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });
});
