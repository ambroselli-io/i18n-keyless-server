import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import McpCard from '@app/components/McpCard';
import { mcpAddCommand, mcpJsonConfig, mcpUrl } from '@app/utils/code-samples';

const MCP_ADD_COMMAND = mcpAddCommand();
const MCP_URL = mcpUrl();
import { renderRoute } from '@app/__tests__/helpers/render';

async function showCard() {
  return await renderRoute(<McpCard />, { url: '/key/key-alpha', pattern: '/key/:key' });
}

describe('McpCard', () => {
  it('shows the connect command and the JSON for other clients, both pointing at the same server', async () => {
    await showCard();

    const card = screen.getByRole('region', { name: /Operate it from your agent/ });
    expect(card).toHaveTextContent(MCP_ADD_COMMAND);
    expect(card).toHaveTextContent('"mcpServers"');
    expect(MCP_ADD_COMMAND).toContain(MCP_URL);
    expect(JSON.parse(mcpJsonConfig()).mcpServers['i18n-keyless'].url).toBe(MCP_URL);
  });

  it('carries no key: the agent gets its own login through OAuth', async () => {
    await showCard();

    const card = screen.getByRole('region', { name: /Operate it from your agent/ });
    expect(card).not.toHaveTextContent('key-alpha');
    expect(card).not.toHaveTextContent('API_KEY');
    expect(card).toHaveTextContent(/OAuth/);
  });

  it('copies the connect command in one click and confirms it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    // Installed after `setup()` on purpose: userEvent puts its own clipboard stub on
    // navigator during setup, and defining this first would simply be overwritten.
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await showCard();

    await user.click(screen.getByRole('button', { name: /Copy the connect command/ }));

    expect(writeText).toHaveBeenCalledWith(MCP_ADD_COMMAND);
    expect(await screen.findByText(/Command copied/)).toBeInTheDocument();
  });

  it('copies the JSON for every other client', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await showCard();

    await user.click(screen.getByRole('button', { name: /Copy the JSON/ }));

    expect(writeText).toHaveBeenCalledWith(mcpJsonConfig());
    expect(await screen.findByText('JSON copied!')).toBeInTheDocument();
  });

  it('goes back to the copy labels two seconds later', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await showCard();

    await user.click(screen.getByRole('button', { name: /Copy the connect command/ }));
    await user.click(screen.getByRole('button', { name: /Copy the JSON/ }));
    expect(await screen.findByText(/Command copied/)).toBeInTheDocument();
    expect(await screen.findByText('JSON copied!')).toBeInTheDocument();

    // Real timers: the card resets itself after 2 s, and fake timers do not mix with the
    // asynchronous router load in `renderRoute`.
    await waitFor(
      () => {
        expect(screen.getByRole('button', { name: /Copy the connect command/ })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Copy the JSON/ })).toBeInTheDocument();
      },
      { timeout: 4000 },
    );
  });
});
