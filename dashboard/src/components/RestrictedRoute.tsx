import { useEffect, type ReactElement } from 'react';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { useMostFreshUser } from '@app/utils/get-most-fresh-user';

/**
 * Gates a screen on a signed-in user; anyone else is sent to the login form, which brings
 * them back here once signed in (`?next=`). The dashboard is the form's default, so it
 * travels without the parameter.
 */
export default function RestrictedRoute({ children, id }: { children: ReactElement; id: string }) {
  const user = useMostFreshUser('RestrictedRoute ' + id);
  const navigate = useNavigate();
  const location = useLocation();
  const here = location.pathname + location.searchStr;

  useEffect(() => {
    // The location moves to /login before this screen unmounts: one navigation, not a
    // second one that would nest `next` into itself.
    if (!user?.email && !location.pathname.startsWith('/login')) {
      navigate({ to: '/login', search: here === '/dashboard' ? {} : { next: here } });
    }
  }, [user, navigate, here, location.pathname]);

  if (!user?.email) {
    return <div>Loading...</div>;
  }

  return children;
}
