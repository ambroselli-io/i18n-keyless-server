import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import AgentSetup from '@app/pages/AgentSetup';
import { renderRoute } from '@app/__tests__/helpers/render';

/**
 * The agent page: the MCP card on its own URL, reachable from the top bar. It belongs to
 * the product and not to a project, so nothing here needs a key or a loaded project.
 */
describe('AgentSetup', () => {
  it('shows the MCP connect card with no project loaded', async () => {
    renderRoute(<AgentSetup />, { url: '/agent', pattern: '/agent' });

    const card = await screen.findByRole('region', { name: /Operate it from your agent/ });
    expect(card).toHaveTextContent('claude mcp add --transport http i18n-keyless');
  });
});
