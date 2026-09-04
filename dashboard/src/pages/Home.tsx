import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import API from '@app/services/api';
import useUser from '@app/zustand/user';
import { useMostFreshUser } from '@app/utils/get-most-fresh-user';
import { Button } from '@app/components/ui/button';

/**
 * The front door of an instance.
 *
 * A fresh instance has no account yet: the first visitor creates the admin account here and
 * lands on the settings screen, where the licence and the AI key go. Every later visit goes
 * straight to the dashboard when signed in — back to the settings for an admin while the
 * instance cannot translate yet — and to the login form otherwise. `GET /instance` is what
 * says which it is.
 */
export default function Home() {
  const navigate = useNavigate();
  const user = useMostFreshUser('Home');
  const [state, setState] = useState<'loading' | 'setup' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    API.get({ path: '/instance' }).then((response) => {
      if (cancelled) return;
      if (!response.ok) {
        setError(response.error || 'Could not reach the API');
        setState('error');
        return;
      }
      if (response.data?.needs_setup) {
        setState('setup');
        return;
      }
      if (!user?.email) {
        navigate({ to: '/login' });
        return;
      }
      // A licence is not needed to translate (the free edition does), only an AI key is.
      const ready = !!response.data?.ai_configured;
      navigate({ to: user.is_admin && !ready ? '/settings' : '/dashboard' });
    });
    return () => {
      cancelled = true;
    };
    // `user` is read once, on arrival: a later sign-in navigates on its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigate]);

  if (state === 'loading') {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-gray-600">Loading...</div>
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div role="alert" className="text-red-600">
          {error}
        </div>
      </div>
    );
  }

  return <SetupForm />;
}

const inputClass =
  'mb-6 w-full rounded-lg border border-gray-300 px-4 py-3 text-base focus:border-blue-500 focus:ring-2 focus:ring-blue-500/10 focus:outline-hidden';
const labelClass = 'mb-2 block w-full text-left text-sm font-semibold text-gray-700';

/**
 * The first account of the instance. It is the admin: it creates projects and invites people
 * — and, right after this form, configures the instance (the licence, the AI key).
 */
function SetupForm() {
  const navigate = useNavigate();
  const [formDisabled, setFormDisabled] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="flex min-h-screen flex-col bg-gray-50">
      <div className="mt-16 flex flex-col items-center justify-center">
        <h1 className="mb-4 text-4xl font-bold">Welcome to your i18n-keyless</h1>
        <h2 className="max-w-xl text-center text-xl font-normal text-gray-600">
          This instance has no account yet. Create yours: it is the admin account, the one that creates
          projects and invites people. The licence and the AI key come right after.
        </h2>
        <div className="w-full max-w-lg p-8 text-center">
          <form
            className="rounded-lg bg-white p-8 shadow-md"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const email = (form.elements.namedItem('email') as HTMLInputElement).value;
              const password = (form.elements.namedItem('password') as HTMLInputElement).value;
              setFormDisabled(true);
              setError(null);
              API.post({ path: '/user/setup', body: { email, password } }).then((response) => {
                if (response.ok && response.data?.user) {
                  useUser.setState({ user: response.data.user });
                  navigate({ to: '/settings' });
                  return;
                }
                setFormDisabled(false);
                setError(response.error || 'Something went wrong');
              });
            }}
          >
            <label htmlFor="email" className={labelClass}>
              Email
            </label>
            <input
              className={inputClass}
              id="email"
              type="email"
              name="email"
              placeholder="you@example.com"
              required
              disabled={formDisabled}
            />
            <label htmlFor="password" className={labelClass}>
              Password
            </label>
            <input
              className={inputClass}
              id="password"
              type="password"
              name="password"
              placeholder="a password"
              required
              minLength={8}
              disabled={formDisabled}
            />
            {error && (
              <p role="alert" className="mb-4 text-sm text-red-600">
                {error}
              </p>
            )}
            <Button
              type="submit"
              className="special-shadow bg-neo-yellow hover:bg-neo-yellow/90 w-full rotate-1 transform font-medium text-black transition-all hover:-translate-y-0.5"
              disabled={formDisabled}
            >
              {formDisabled ? 'Creating...' : 'Create the admin account'}
            </Button>
          </form>
        </div>
      </div>
    </div>
  );
}
