import { Button } from '@app/components/ui/button';
import API from '@app/services/api';
import useUser from '@app/zustand/user';
import { useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';

export default function Login() {
  const [formDisabled, setFormDisabled] = useState(false);
  // The invitation e-mail links to /login?token=…, which turns the form into a
  // set-your-password form. `strict: false` so the test harness can mount this page
  // under a bare route.
  const { token, next } = useSearch({ strict: false }) as { token?: string; next?: string };
  const navigate = useNavigate();
  // Only a path on this origin: a `next` of `https://elsewhere` or `//elsewhere` would turn
  // the login form into an open redirect.
  const destination = next && next.startsWith('/') && !next.startsWith('//') ? next : '/dashboard';
  return (
    <div className="flex min-h-screen flex-col bg-gray-50">
      <div className="mt-16 flex flex-col items-center justify-center">
        <h1 className="mb-4 text-4xl font-bold">i18n-keyless</h1>
        <h2 className="max-w-xl text-center text-xl font-normal text-gray-600">
          Ultimate DX for i18n implementation.
        </h2>
        <div className="w-full max-w-lg p-8 text-center">
          <form
            className="rounded-lg bg-white p-8 shadow-md"
            onSubmit={(e) => {
              // save email in localstorage
              e.preventDefault();
              const form = e.currentTarget;
              // `form.elements.namedItem(...)` rather than `form.email`: the latter is a
              // legacy getter that browsers implement and jsdom does not, and TypeScript
              // waves it through only because HTMLFormElement carries an `[name: string]:
              // any` index signature — so a misspelt field name would compile too.
              const email = (form.elements.namedItem('email') as HTMLInputElement).value;
              const password = (form.elements.namedItem('password') as HTMLInputElement).value;
              window.localStorage.setItem('email', email);
              setFormDisabled(true);
              API.post({
                path: '/user/connexion',
                body: {
                  email,
                  passwordUser: password,
                  // `null`, not `undefined`: the key must survive JSON.stringify so the API
                  // keeps receiving the same body it always has.
                  newUserToken: token ?? null,
                },
              }).then((response) => {
                if (response.error) {
                  alert(response.error);
                }
                if (response.ok) {
                  useUser.setState({ user: response.data.user });

                  navigate({ href: destination });
                }
              });
            }}
          >
            <div>
              <label
                htmlFor="email"
                className="mb-2 block w-full text-left text-sm font-semibold text-gray-700"
              >
                Email
              </label>
              <input
                className="mb-6 w-full rounded-lg border border-gray-300 px-4 py-3 text-base focus:border-blue-500 focus:ring-2 focus:ring-blue-500/10 focus:outline-hidden"
                id="email"
                type="email"
                name="email"
                placeholder="your@email.com"
                required
                disabled={formDisabled}
                defaultValue={import.meta.env.VITE_EMAIL}
              />
              <label
                htmlFor="password"
                className="mb-2 block w-full text-left text-sm font-semibold text-gray-700"
              >
                {token ? 'New password' : 'Password'}
              </label>
              <input
                className="mb-6 w-full rounded-lg border border-gray-300 px-4 py-3 text-base focus:border-blue-500 focus:ring-2 focus:ring-blue-500/10 focus:outline-hidden"
                id="password"
                type="password"
                name="password"
                placeholder="your password"
                required
                disabled={formDisabled}
                defaultValue={import.meta.env.VITE_PASSWORD}
              />
            </div>
            <div className="text-center">
              <Button
                type="submit"
                className="special-shadow bg-neo-yellow hover:bg-neo-yellow/90 mt-6 w-full rotate-1 transform font-medium text-black transition-all hover:-translate-y-0.5"
                disabled={formDisabled}
              >
                {formDisabled ? 'Signing in...' : 'Sign In'}
              </Button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
