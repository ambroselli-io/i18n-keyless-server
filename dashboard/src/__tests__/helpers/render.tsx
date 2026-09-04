import type { ReactElement } from 'react';
import { render } from '@testing-library/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useLocation,
} from '@tanstack/react-router';

/**
 * The one file in the suite that is allowed to import a router.
 *
 * Everything else is expressed as "put the app at this URL and show me this screen". No test
 * imports a router, asserts on a router object, or knows that `useParams` exists — which is
 * what let the whole suite move from app-tanstack to this package unchanged.
 *
 * The router built here is a minimal stand-in for `src/router.tsx`: what it owes a test is a
 * router the screen can read its params and its search from.
 */

let currentLocation = '/';

function LocationRecorder() {
  const location = useLocation();
  currentLocation = location.pathname + location.searchStr;
  return null;
}

/** Where the app is now, as a path. Use it to assert redirects and link targets. */
export function currentPath(): string {
  return currentLocation;
}

export interface RenderRouteOptions {
  /** The URL the user arrives at, including any query string. */
  url?: string;
  /**
   * The pattern the screen is mounted under, when the URL carries parameters. Defaults to
   * `url`. Both spellings work: `/key/:key` and `*`, or `/key/$key` and `$`.
   */
  pattern?: string;
}

export async function renderRoute(screen: ReactElement, options: RenderRouteOptions = {}) {
  const url = options.url ?? '/';
  const pattern = (options.pattern ?? url.split('?')[0]).replace(/:([^/]+)/g, '$$$1').replace(/\*/g, '$$');
  currentLocation = url;

  const rootRoute = createRootRoute({
    component: () => (
      <>
        <LocationRecorder />
        <Outlet />
      </>
    ),
  });
  const screenRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: pattern,
    component: () => screen,
  });
  // Catches redirects away from the screen under test so `currentPath()` can see them —
  // unless the screen is itself mounted on the splat, where a second one would be a
  // duplicate route id.
  const catchAllRoute =
    pattern === '$'
      ? undefined
      : createRoute({ getParentRoute: () => rootRoute, path: '$', component: () => null });

  const router = createRouter({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    routeTree: rootRoute.addChildren([screenRoute, catchAllRoute].filter(Boolean) as any),
    history: createMemoryHistory({ initialEntries: [url] }),
    defaultPreload: false,
    scrollRestoration: false,
  });

  // TanStack resolves its matches asynchronously: loading the router BEFORE handing it to
  // React is what lets a test assert synchronously right after `await renderRoute(...)`.
  await router.load();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return render(<RouterProvider router={router as any} />);
}
