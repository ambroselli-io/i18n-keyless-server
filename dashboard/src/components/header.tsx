import { Link, useLocation } from '@tanstack/react-router';
import { useMostFreshUser } from '@app/utils/get-most-fresh-user';
import useUser from '@app/zustand/user';
import API from '@app/services/api';
import { usePageTitle } from '@app/zustand/page-title';

/**
 * Brand, the title of the screen, docs, agent setup, and the session. Nothing to sell here:
 * this is the product, not the site.
 */
export function Header() {
  const user = useMostFreshUser('header');
  const pathname = useLocation().pathname;
  // The screen's own title, published by the page (see zustand/page-title.ts). It sits here
  // and not in the page so a wide toolbar keeps the whole width of the window.
  const title = usePageTitle((state) => state.title);

  const logout = () => {
    API.post({ path: '/user/logout' }).then(() => {
      useUser.getState().setUser(null);
      window.location.assign('/login');
    });
  };

  return (
    <header className="sticky top-0 z-50 w-full border-b border-gray-200 bg-[#FFFAF0]/80 backdrop-blur-xs">
      <div className="container mx-auto flex h-16 items-center justify-between px-4 md:px-6">
        <div className="flex min-w-0 items-center gap-4">
          <Link to="/" className="flex shrink-0 items-center">
            <span className="-rotate-1 transform text-xl font-bold tracking-tight text-gray-900">
              i18n-keyless
            </span>
          </Link>
          {!!title && (
            <h1 className="min-w-0 truncate border-l border-gray-300 pl-4 text-lg font-bold text-gray-900">
              {title}
            </h1>
          )}
        </div>
        <nav className="flex shrink-0 items-center gap-6">
          <a
            href="https://docs.i18n-keyless.com/docs/quick-setup"
            className="hover:text-primary text-sm font-medium transition-colors"
          >
            Docs
          </a>
          <Link to="/agent" className="hover:text-primary text-sm font-medium transition-colors">
            Agent setup
          </Link>
          {user?.email ? (
            <>
              {!pathname.startsWith('/dashboard') && (
                <Link
                  to="/dashboard"
                  className="text-muted-foreground hover:text-primary text-sm font-medium"
                >
                  Dashboard
                </Link>
              )}
              {user.is_admin && !pathname.startsWith('/settings') && (
                <Link to="/settings" className="text-muted-foreground hover:text-primary text-sm font-medium">
                  Settings
                </Link>
              )}
              <button
                onClick={logout}
                className="text-muted-foreground hover:text-primary text-sm font-medium"
              >
                Logout
              </button>
            </>
          ) : (
            !pathname.startsWith('/login') && (
              <Link to="/login" className="text-muted-foreground hover:text-primary text-sm font-medium">
                Login
              </Link>
            )
          )}
        </nav>
      </div>
    </header>
  );
}
