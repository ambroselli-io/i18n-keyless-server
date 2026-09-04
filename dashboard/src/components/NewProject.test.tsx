import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import NewProject from '@app/components/NewProject';
import { renderRoute, currentPath } from '@app/__tests__/helpers/render';
import { mockRoute, requestsFor } from '@app/__tests__/helpers/http';

/**
 * A project is live the moment it is created: one field, one request, and the onboarding
 * screen. Whether the visitor may create one at all is the Dashboard's decision (admins
 * only); this component is what an admin sees.
 */
async function showNewProject() {
  return await renderRoute(<NewProject />, { url: '/dashboard' });
}

async function submit(appName = 'My App') {
  const user = userEvent.setup();
  const appNameField = screen.getByLabelText(/^app name$/i);
  await user.clear(appNameField);
  await user.type(appNameField, appName);
  await user.click(screen.getByRole('button', { name: /create the project/i }));
  return user;
}

describe('NewProject', () => {
  it('asks for the app name and nothing else', async () => {
    await showNewProject();

    expect(screen.getByLabelText(/^app name$/i)).toHaveValue('');
    expect(screen.queryByLabelText(/^email$/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^password$/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^plan$/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/month/i)).not.toBeInTheDocument();
  });

  it('creates the project and opens its key page', async () => {
    mockRoute('POST', '/project', { ok: true, data: { project: { key: 'key-alpha', app_name: 'Alpha' } } });

    await showNewProject();
    await submit('Alpha');

    await waitFor(() => expect(requestsFor('POST', '/project')).toHaveLength(1));
    expect(requestsFor('POST', '/project')[0].body).toEqual({ app_name: 'Alpha' });
    await waitFor(() => expect(currentPath()).toBe('/key/key-alpha'));
  });

  it('reports the reason and stays put when the API refuses', async () => {
    mockRoute('POST', '/project', { ok: false, error: 'Only an admin can create a project' }, 403);

    await showNewProject();
    await submit();

    expect(await screen.findByRole('alert')).toHaveTextContent('Only an admin can create a project');
    expect(currentPath()).toBe('/dashboard');
    // and the form is usable again
    expect(screen.getByRole('button', { name: /create the project/i })).toBeEnabled();
  });

  it('stays put when the API accepts but returns no project', async () => {
    mockRoute('POST', '/project', { ok: true, data: {} });

    await showNewProject();
    await submit();

    await waitFor(() => expect(requestsFor('POST', '/project')).toHaveLength(1));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(currentPath()).toBe('/dashboard');
  });

  it('shows no price anywhere', async () => {
    await showNewProject();

    expect(screen.queryByText(/€/)).not.toBeInTheDocument();
    expect(screen.queryByText(/per token/i)).not.toBeInTheDocument();
  });
});
