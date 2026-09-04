import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import RestrictedRoute from '@app/components/RestrictedRoute';
import useUser from '@app/zustand/user';
import { currentPath, renderRoute } from '@app/__tests__/helpers/render';

/**
 * The guard that used to be asserted through `App.tsx`, when the route table and the guard
 * lived in the same file. Under TanStack Start the route files are declarations —
 * `routes/_layout.dashboard.tsx` says `component: () => <RestrictedRoute><Dashboard/></…>`
 * — so the behaviour worth testing is the guard itself, and `e2e/seo.spec.ts` is what
 * checks that each URL reaches the screen it should.
 */

function Protected() {
  return <div>Secret content</div>;
}

async function showProtected(url = '/dashboard') {
  return renderRoute(
    <RestrictedRoute id="test">
      <Protected />
    </RestrictedRoute>,
    { url, pattern: url.split('?')[0] },
  );
}

describe('RestrictedRoute', () => {
  it('lets a signed-in user through', async () => {
    useUser.setState({ user: { email: 'dev@example.com' } as never });

    await showProtected();

    expect(screen.getByText('Secret content')).toBeInTheDocument();
  });

  it('sends a signed-out visitor to the sign-in page', async () => {
    await showProtected();

    // Asserting the redirect, not merely that the content is absent: the weaker form
    // passes even when the guard renders nothing at all and strands the visitor.
    await waitFor(() => expect(currentPath()).toBe('/login'));
    expect(screen.queryByText('Secret content')).not.toBeInTheDocument();
  });

  it('tells the sign-in page where the visitor was heading, so it can bring them back', async () => {
    await showProtected('/key/key-alpha');

    await waitFor(() => expect(currentPath()).toBe('/login?next=%2Fkey%2Fkey-alpha'));
  });

  it('turns away a user record that carries no email', async () => {
    // The guard tests `user?.email`. A half-populated record — which is what a partial
    // rehydration from localStorage produces — must not count as signed in.
    useUser.setState({ user: {} as never });

    await showProtected();

    await waitFor(() => expect(currentPath()).toBe('/login'));
    expect(screen.queryByText('Secret content')).not.toBeInTheDocument();
  });

  it('shows a placeholder rather than nothing while it decides', async () => {
    // The server has no localStorage, so it always renders this branch, and so does the
    // first client render. It must not be a blank screen.
    await showProtected();

    expect(screen.getByText('Loading...')).toBeInTheDocument();
  });
});

beforeEach(() => {
  useUser.setState({ user: null });
});
