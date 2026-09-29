import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Dashboard from '@app/pages/Dashboard';
import useUser from '@app/zustand/user';
import { renderRoute } from '@app/__tests__/helpers/render';
import { mockRoute, mockMalformedJson, requestsFor, deferred } from '@app/__tests__/helpers/http';
import { aProject, projectsPayload } from '@app/__tests__/helpers/fixtures';

/** What `GET /instance` says on an instance that is set up; a test overrides it to say otherwise. */
function instancePayload(
  overrides: {
    licensed?: boolean;
    ai_configured?: boolean;
    project_count?: number;
    free_project_limit?: number;
  } = {},
) {
  return {
    ok: true,
    data: {
      needs_setup: false,
      version: '1.0.0',
      sentry_dsn: null,
      licensed: true,
      ai_configured: true,
      project_count: 1,
      free_project_limit: 1,
      ...overrides,
    },
  };
}

beforeEach(() => {
  // Most of the dashboard is the same for everyone; the admin-only parts have their own
  // describe below.
  useUser.setState({ user: { email: 'dev@example.com', is_admin: false } });
  mockRoute('GET', '/instance', instancePayload());
  mockRoute('GET', '/instance/settings', { ok: true, data: { ai: { refusal: null } } });
});

async function showDashboard() {
  return await renderRoute(<Dashboard />, { url: '/dashboard' });
}

describe('Dashboard AI refusal banner', () => {
  const refused = {
    ok: true,
    data: { ai: { refusal: { message: 'You have no credits remaining.', at: '2026-09-28T17:30:28.000Z' } } },
  };

  it('tells an admin the provider refuses, and links to the reason', async () => {
    useUser.setState({ user: { email: 'admin@example.com', is_admin: true } });
    mockRoute('GET', '/instance/settings', refused);
    mockRoute('GET', '/project', projectsPayload([]));
    await showDashboard();

    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent('Your AI provider refuses the translations');
    // the provider's words stay on the settings page
    expect(banner).not.toHaveTextContent('credits remaining');
    expect(within(banner).getByRole('link', { name: 'See what it said' })).toHaveAttribute(
      'href',
      '/settings#settings-ai',
    );
  });

  it('asks nothing and shows nothing to a member', async () => {
    mockRoute('GET', '/instance/settings', refused);
    mockRoute('GET', '/project', projectsPayload([]));
    await showDashboard();

    await screen.findByRole('heading', { name: 'Your Projects' });
    expect(screen.queryByText(/refuses the translations/)).not.toBeInTheDocument();
    expect(requestsFor('GET', '/instance/settings')).toHaveLength(0);
  });
});

describe('Dashboard readiness banner', () => {
  it('shows nothing when the instance can translate', async () => {
    mockRoute('GET', '/project', projectsPayload([]));
    await showDashboard();
    await screen.findByRole('heading', { name: 'Your Projects' });
    expect(screen.queryByText(/not ready to translate/i)).not.toBeInTheDocument();
  });

  it('sends an admin to the settings when the AI key is missing', async () => {
    useUser.setState({ user: { email: 'admin@example.com', is_admin: true } });
    mockRoute('GET', '/instance', instancePayload({ ai_configured: false }));
    mockRoute('GET', '/project', projectsPayload([]));
    await showDashboard();

    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent('not ready to translate: no AI key.');
    expect(within(banner).getByRole('link', { name: /finish the setup/i })).toHaveAttribute(
      'href',
      '/settings',
    );
  });

  it('tells a member to ask an admin', async () => {
    mockRoute('GET', '/instance', instancePayload({ ai_configured: false }));
    mockRoute('GET', '/project', projectsPayload([]));
    await showDashboard();

    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent('no AI key.');
    expect(banner).toHaveTextContent(/ask an admin/i);
    expect(within(banner).queryByRole('link')).not.toBeInTheDocument();
  });

  it('says nothing about the licence: an unlicensed instance translates', async () => {
    mockRoute('GET', '/instance', instancePayload({ licensed: false }));
    mockRoute('GET', '/project', projectsPayload([]));
    await showDashboard();
    await screen.findByRole('heading', { name: 'Your Projects' });
    expect(screen.queryByText(/not ready to translate/i)).not.toBeInTheDocument();
  });
});

/** The free edition runs one project; the licence is what buys the second. */
describe('Dashboard free-edition banner', () => {
  it('is silent while the free project is still available, and on a licensed instance', async () => {
    mockRoute('GET', '/instance', instancePayload({ licensed: false, project_count: 0 }));
    mockRoute('GET', '/project', projectsPayload([]));
    await showDashboard();
    await screen.findByRole('heading', { name: 'Your Projects' });
    expect(screen.queryByText(/free edition/i)).not.toBeInTheDocument();
  });

  it('shows a donation prompt on an unlicensed instance', async () => {
    useUser.setState({ user: { email: 'admin@example.com', is_admin: true } });
    mockRoute('GET', '/instance', instancePayload({ licensed: false, project_count: 1 }));
    mockRoute('GET', '/project', projectsPayload([]));
    await showDashboard();

    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent(/support i18n-keyless/i);
    expect(banner).toHaveTextContent(/donate now/i);
  });
});

/** The card for a named project, so assertions cannot accidentally match a sibling card. */
async function cardFor(name: string) {
  const heading = await screen.findByRole('heading', { name });
  return heading.parentElement as HTMLElement;
}

describe('Dashboard loading and failure', () => {
  it('says it is loading until the projects arrive', async () => {
    const pending = deferred<unknown>();
    mockRoute('GET', '/project', () => pending.promise);

    await showDashboard();

    expect(screen.getByText('Loading projects...')).toBeInTheDocument();

    pending.resolve(projectsPayload([]));
    await waitFor(() => expect(screen.queryByText('Loading projects...')).not.toBeInTheDocument());
  });

  it('asks the API for the projects exactly once', async () => {
    mockRoute('GET', '/project', projectsPayload([]));

    await showDashboard();

    await waitFor(() => expect(requestsFor('GET', '/project')).toHaveLength(1));
  });

  it('shows a message rather than a blank screen when the response is unreadable', async () => {
    // The API layer hands back a raw Response here, so `response.data.projects` throws and
    // the catch takes over. Without it the screen would stay on "Loading projects..."
    // forever.
    mockMalformedJson('GET', '/project');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await showDashboard();

    expect(await screen.findByText('Failed to fetch projects')).toBeInTheDocument();
  });

  it('recovers when an accepted response has no projects field at all', async () => {
    // `response.ok` is true so the happy path runs, then `response.data.projects` throws.
    // Only the catch keeps the screen from being stuck on "Loading projects...".
    mockRoute('GET', '/project', { ok: true });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await showDashboard();

    expect(await screen.findByText('Failed to fetch projects')).toBeInTheDocument();
  });

  it('shows the reason the API gave when the request is refused', async () => {
    mockRoute('GET', '/project', { ok: false, error: 'Your session has expired' }, 401);

    await showDashboard();

    expect(await screen.findByText('Your session has expired')).toBeInTheDocument();
  });

  it('falls back to a generic message when the API refuses without one', async () => {
    mockRoute('GET', '/project', { ok: false });

    await showDashboard();

    expect(await screen.findByText('Failed to fetch projects')).toBeInTheDocument();
  });
});

describe('Dashboard project list', () => {
  it('counts the projects for the user', async () => {
    mockRoute(
      'GET',
      '/project',
      projectsPayload([aProject({ key: 'k1' }), aProject({ key: 'k2' }), aProject({ key: 'k3' })]),
    );

    await showDashboard();

    expect(await screen.findByText('You have 3 projects.')).toBeInTheDocument();
  });

  it('shows the name, the key and the translation counts of each project', async () => {
    mockRoute(
      'GET',
      '/project',
      projectsPayload([
        aProject({
          key: 'key-alpha',
          app_name: 'Alpha',
          number_of_translations: 42,
          translations_llm_tokens: 1234,
        }),
      ]),
    );

    await showDashboard();

    const card = await cardFor('Alpha');
    expect(within(card).getByText('key-alpha')).toBeInTheDocument();
    expect(within(card).getByText('42')).toBeInTheDocument();
    expect(within(card).getByText('(1234 tokens)')).toBeInTheDocument();
  });

  it('names a project that has no name, rather than showing a blank card', async () => {
    mockRoute('GET', '/project', projectsPayload([aProject({ app_name: null })]));

    await showDashboard();

    expect(await screen.findByRole('heading', { name: 'Unnamed Project' })).toBeInTheDocument();
  });

  it('links each project to its key page and its translations page', async () => {
    mockRoute('GET', '/project', projectsPayload([aProject({ key: 'key-alpha', app_name: 'Alpha' })]));

    await showDashboard();

    const card = await cardFor('Alpha');
    expect(within(card).getByRole('link', { name: /API Key/ })).toHaveAttribute('href', '/key/key-alpha');
    expect(within(card).getByRole('link', { name: /Translations/ })).toHaveAttribute(
      'href',
      '/translations/key-alpha',
    );
  });
});

describe('Dashboard billing link', () => {
  it('shows where to manage the subscription when the project has one, and nothing otherwise', async () => {
    mockRoute(
      'GET',
      '/project',
      projectsPayload([
        aProject({
          key: 'key-paid',
          app_name: 'Paid',
          billing_url: 'https://shop.test/api/billing/sub_1.mac',
        }),
        aProject({ key: 'key-own', app_name: 'Own', billing_url: null }),
      ]),
    );

    await showDashboard();

    const paid = await cardFor('Paid');
    expect(within(paid).getByRole('link', { name: 'Manage subscription' })).toHaveAttribute(
      'href',
      'https://shop.test/api/billing/sub_1.mac',
    );
    const own = await cardFor('Own');
    expect(within(own).queryByRole('link', { name: 'Manage subscription' })).not.toBeInTheDocument();
  });
});

describe('Dashboard usage figures', () => {
  it('adds the stored tokens to this month usage for the total', async () => {
    mockRoute(
      'GET',
      '/project',
      projectsPayload([
        aProject({ app_name: 'Alpha', translations_llm_tokens: 8000, running_monthly_usage: 3000 }),
      ]),
    );

    await showDashboard();

    const card = await cardFor('Alpha');
    expect(within(card).getByText('11000')).toBeInTheDocument();
  });
});

describe('Dashboard for an admin', () => {
  beforeEach(() => {
    useUser.setState({ user: { email: 'admin@example.com', is_admin: true } });
  });

  it('offers the new-project form to an admin, and to nobody else', async () => {
    mockRoute('GET', '/project', projectsPayload([aProject({ app_name: 'Alpha' })]));
    await showDashboard();
    expect(await screen.findByRole('heading', { name: 'New Project' })).toBeInTheDocument();
    expect(screen.getByLabelText(/^app name$/i)).toBeInTheDocument();

    useUser.setState({ user: { email: 'member@example.com', is_admin: false } });
    await showDashboard();
    await screen.findAllByRole('heading', { name: 'Alpha' });
    expect(screen.queryByRole('heading', { name: 'New Project' })).not.toBeInTheDocument();
  });

  it('pauses a project with the project key as bearer, and resumes it', async () => {
    mockRoute('GET', '/project', projectsPayload([aProject({ app_name: 'Alpha', key: 'key-alpha' })]));
    mockRoute('PUT', '/project/status', { ok: true, data: {} });
    const user = userEvent.setup();

    await showDashboard();
    const card = await cardFor('Alpha');
    expect(within(card).getByText('Project active')).toBeInTheDocument();

    await user.click(within(card).getByRole('button', { name: /pause project/i }));
    await within(card).findByText('Project paused');
    expect(requestsFor('PUT', '/project/status')).toHaveLength(1);
    expect(requestsFor('PUT', '/project/status')[0].headers.authorization).toBe('Bearer key-alpha');
    expect(requestsFor('PUT', '/project/status')[0].body).toEqual({ active: false });

    await user.click(within(card).getByRole('button', { name: /resume project/i }));
    await within(card).findByText('Project active');
    expect(requestsFor('PUT', '/project/status')[1].body).toEqual({ active: true });
  });

  it('shows a paused project as paused on arrival', async () => {
    mockRoute(
      'GET',
      '/project',
      projectsPayload([aProject({ app_name: 'Alpha', deactivated_at: '2026-01-01T00:00:00.000Z' })]),
    );
    await showDashboard();
    const card = await cardFor('Alpha');
    expect(within(card).getByText('Project paused')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: /resume project/i })).toBeInTheDocument();
  });

  it('shows the API error when the pause is refused', async () => {
    mockRoute('GET', '/project', projectsPayload([aProject({ app_name: 'Alpha' })]));
    mockRoute('PUT', '/project/status', { ok: false, error: 'Unauthorized' }, 400);
    const user = userEvent.setup();

    await showDashboard();
    const card = await cardFor('Alpha');
    await user.click(within(card).getByRole('button', { name: /pause project/i }));

    expect(await within(card).findByRole('alert')).toHaveTextContent('Unauthorized');
    expect(within(card).getByText('Project active')).toBeInTheDocument();
  });
});

describe('Dashboard for a member', () => {
  it('shows no pause button and no new-project form', async () => {
    mockRoute('GET', '/project', projectsPayload([aProject({ app_name: 'Alpha' })]));
    await showDashboard();
    const card = await cardFor('Alpha');
    expect(within(card).queryByRole('button', { name: /pause project/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'New Project' })).not.toBeInTheDocument();
  });

  it('tells a member with no project whom to ask', async () => {
    mockRoute('GET', '/project', projectsPayload([]));
    await showDashboard();
    expect(await screen.findByText(/ask an admin of this instance/i)).toBeInTheDocument();
  });
});
