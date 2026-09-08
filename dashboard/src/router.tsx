import { createRootRoute, createRoute, createRouter, Outlet } from '@tanstack/react-router';
import Layout from '@app/components/Layout';
import NotFound from '@app/components/NotFound';
import UnexpectedError from '@app/components/UnexpectedError';
import Home from '@app/pages/Home';
import Login from '@app/pages/Login';
import Dashboard from '@app/pages/Dashboard';
import ActivatedKey from '@app/pages/ActivatedKey';
import Translations from '@app/pages/Translations';
import OAuthConsent from '@app/pages/OAuthConsent';
import Settings from '@app/pages/Settings';
import AgentSetup from '@app/pages/AgentSetup';
import RestrictedRoute from '@app/components/RestrictedRoute';

/**
 * The route table, in code: a URL, a page. Behaviour lives in `pages/` and `components/`,
 * which is what keeps the unit suite router-agnostic (see src/__tests__/README.md).
 */
const rootRoute = createRootRoute({
  component: () => (
    <Layout>
      <Outlet />
    </Layout>
  ),
  notFoundComponent: NotFound,
  errorComponent: ({ reset }) => <UnexpectedError resetErrorBoundary={reset} />,
});

const asString = (value: unknown) => (typeof value === 'string' ? value : undefined);

const routes = [
  createRoute({ getParentRoute: () => rootRoute, path: '/', component: Home }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/login',
    // The invitation link is /login?token=…, which turns the form into a set-your-password form.
    // `next` is where a signed-out visitor was heading (the shop sends a returning buyer
    // straight to /key/<key>); the form goes there once signed in.
    validateSearch: (search: Record<string, unknown>): { token?: string; next?: string } => ({
      token: asString(search.token),
      next: asString(search.next),
    }),
    component: Login,
  }),
  // Generic on purpose: the MCP card names no project and carries no key, so it is a page
  // of the product, not of a project.
  createRoute({ getParentRoute: () => rootRoute, path: '/agent', component: AgentSetup }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/dashboard',
    component: () => (
      <RestrictedRoute id="dashboard">
        <Dashboard />
      </RestrictedRoute>
    ),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/settings',
    component: () => (
      <RestrictedRoute id="settings">
        <Settings />
      </RestrictedRoute>
    ),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/key/$key',
    component: () => (
      <RestrictedRoute id="key">
        <ActivatedKey />
      </RestrictedRoute>
    ),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/translations/$key',
    component: () => (
      <RestrictedRoute id="translations">
        <Translations />
      </RestrictedRoute>
    ),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/oauth/consent',
    validateSearch: (search: Record<string, unknown>): { request_id?: string } => ({
      request_id: asString(search.request_id),
    }),
    component: OAuthConsent,
  }),
];

export const router = createRouter({
  routeTree: rootRoute.addChildren(routes),
  scrollRestoration: true,
  defaultPreload: 'intent',
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
