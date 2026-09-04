import { useEffect, useState } from 'react';
import { useSearch } from '@tanstack/react-router';
import API from '@app/services/api';
import useUser from '@app/zustand/user';
import { useMostFreshUser } from '@app/utils/get-most-fresh-user';
import { Button } from '@app/components/ui/button';

/**
 * The consent screen of the MCP OAuth flow — the only page an agent's user ever sees.
 *
 * The agent opened the browser here with a `request_id` minted by `GET /authorize`. A visitor
 * with no session signs in right here rather than being bounced to /login, so the request id
 * survives; it is therefore NOT behind `RestrictedRoute`.
 *
 * Three states: no session (sign in), signed in (pick a project, approve or deny), and the
 * redirect back to the agent.
 */

interface ConsentRequest {
  client_name: string;
  scopes: string[];
  expires_at: string;
}

interface Project {
  key: string;
  app_name: string | null;
}

const SCOPE_LABELS: Record<string, string> = {
  'i18n:read': 'Read your translations and project settings',
  'i18n:write': 'Add, fix and delete translations, change your languages',
  'i18n:account': 'Create projects and manage team members',
};

const inputClass =
  'mb-6 w-full rounded-lg border border-gray-300 px-4 py-3 text-base focus:border-blue-500 focus:ring-2 focus:ring-blue-500/10 focus:outline-hidden';
const labelClass = 'mb-2 block w-full text-left text-sm font-semibold text-gray-700';

export default function OAuthConsent() {
  // `strict: false`: readable under the bare router the test harness builds.
  const { request_id: requestId } = useSearch({ strict: false }) as { request_id?: string };
  const user = useMostFreshUser('OAuthConsent');
  const [request, setRequest] = useState<ConsentRequest | null>(null);
  const [requestState, setRequestState] = useState<'loading' | 'ready' | 'missing'>('loading');

  // A visitor may hold a valid cookie and an empty store (a fresh browser profile that was
  // signed in elsewhere): ask the API who the cookie is before showing the login form.
  useEffect(() => {
    if (user?.email) return;
    API.get({ path: '/user/me' }).then((response) => {
      if (response.ok && response.data?.user?.email) useUser.setState({ user: response.data.user });
    });
  }, [user?.email]);

  useEffect(() => {
    if (!requestId) {
      setRequestState('missing');
      return;
    }
    API.get({ path: `/oauth/request/${requestId}` }).then((response) => {
      if (response.ok && response.data) {
        setRequest(response.data);
        setRequestState('ready');
      } else {
        setRequestState('missing');
      }
    });
  }, [requestId]);

  return (
    <div className="flex min-h-screen flex-col bg-gray-50">
      <div className="mt-16 flex flex-col items-center justify-center">
        <h1 className="mb-4 text-4xl font-bold">i18n-keyless</h1>
        <h2 className="max-w-xl text-center text-xl font-normal text-gray-600">
          Connect your agent to your project.
        </h2>
        <div className="w-full max-w-lg p-8">
          {requestState === 'loading' && <p className="text-center text-gray-600">Loading...</p>}
          {requestState === 'missing' && (
            <p role="alert" className="rounded-lg bg-white p-8 text-center text-gray-800 shadow-md">
              This request expired or does not exist. Go back to your agent and connect again.
            </p>
          )}
          {requestState === 'ready' && request && requestId && (
            <>
              <RequestSummary request={request} />
              {user?.email ? <SignedIn requestId={requestId} email={user.email} /> : <SignedOut />}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function RequestSummary({ request }: { request: ConsentRequest }) {
  return (
    <div className="mb-6 rounded-lg border-4 border-black bg-white p-6 shadow-md">
      <p className="text-lg">
        <span className="font-bold">{request.client_name}</span> wants to:
      </p>
      <ul className="mt-3 list-disc pl-6 text-gray-800">
        {request.scopes.map((scope) => (
          <li key={scope}>{SCOPE_LABELS[scope] ?? scope}</li>
        ))}
      </ul>
    </div>
  );
}

/** No session: sign in here, so the pending request survives. */
function SignedOut() {
  return (
    <div className="rounded-lg bg-white p-8 shadow-md">
      <h3 className="mb-4 text-2xl font-bold">Sign in</h3>
      <LoginForm />
    </div>
  );
}

function LoginForm() {
  const [formDisabled, setFormDisabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const email = (form.elements.namedItem('email') as HTMLInputElement).value;
        const password = (form.elements.namedItem('password') as HTMLInputElement).value;
        setFormDisabled(true);
        setError(null);
        // The same body as pages/Login.tsx: `newUserToken` must survive JSON.stringify.
        API.post({
          path: '/user/connexion',
          body: { email, passwordUser: password, newUserToken: null },
        }).then((response) => {
          setFormDisabled(false);
          if (response.error) setError(response.error);
          if (response.ok) useUser.setState({ user: response.data.user });
        });
      }}
    >
      <label htmlFor="login-email" className={labelClass}>
        Email
      </label>
      <input
        className={inputClass}
        id="login-email"
        type="email"
        name="email"
        placeholder="your@email.com"
        required
        disabled={formDisabled}
      />
      <label htmlFor="login-password" className={labelClass}>
        Password
      </label>
      <input
        className={inputClass}
        id="login-password"
        type="password"
        name="password"
        placeholder="your password"
        required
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
        {formDisabled ? 'Signing in...' : 'Sign In'}
      </Button>
    </form>
  );
}

/** Pick the project the agent gets, then approve or deny. */
function SignedIn({ requestId, email }: { requestId: string; email: string }) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [selected, setSelected] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    API.get({ path: '/project/' }).then((response) => {
      const list: Project[] = response.ok && response.data?.projects ? response.data.projects : [];
      setProjects(list);
      if (list.length === 1) setSelected(list[0].key);
    });
  }, []);

  const decide = (approve: boolean) => {
    setBusy(true);
    setError(null);
    API.post({
      path: '/oauth/consent',
      body: { request_id: requestId, api_key: selected, approve },
    }).then((response) => {
      if (response.ok && response.data?.redirect_url) {
        window.location.href = response.data.redirect_url;
        return;
      }
      setBusy(false);
      setError(response.error || 'Something went wrong. Go back to your agent and connect again.');
    });
  };

  if (projects === null) {
    return <p className="text-center text-gray-600">Loading your projects...</p>;
  }

  if (projects.length === 0) {
    return (
      <div className="rounded-lg bg-white p-8 shadow-md">
        <h3 className="mb-4 text-2xl font-bold">No project yet</h3>
        <p role="alert" className="text-sm text-gray-600">
          Signed in as <span className="font-semibold">{email}</span>, with no project to connect the agent
          to. Create one from the dashboard if you are an admin, or ask an admin of this instance to add you
          to one, then connect again.
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-lg bg-white p-8 shadow-md">
      <p className="mb-4 text-sm text-gray-600">
        Signed in as <span className="font-semibold">{email}</span>
      </p>
      <fieldset className="mb-6">
        <legend className="mb-2 text-sm font-semibold text-gray-700">
          Which project does your agent get?
        </legend>
        {projects.map((project) => (
          <label
            key={project.key}
            className="mb-2 flex cursor-pointer items-center gap-3 rounded-md border-2 border-gray-200 px-4 py-3 hover:border-black"
          >
            <input
              type="radio"
              name="api_key"
              value={project.key}
              checked={selected === project.key}
              onChange={() => setSelected(project.key)}
            />
            <span className="font-medium">{project.app_name || project.key}</span>
          </label>
        ))}
      </fieldset>
      {error && (
        <p role="alert" className="mb-4 text-sm text-red-600">
          {error}
        </p>
      )}
      <div className="flex gap-4">
        <Button
          type="button"
          onClick={() => decide(true)}
          disabled={busy || !selected}
          className="special-shadow bg-neo-green hover:bg-neo-green/90 flex-1 -rotate-1 transform font-medium text-black transition-all hover:-translate-y-0.5"
        >
          Approve
        </Button>
        <Button
          type="button"
          onClick={() => decide(false)}
          disabled={busy}
          className="special-shadow flex-1 rotate-1 transform bg-white font-medium text-black transition-all hover:-translate-y-0.5 hover:bg-gray-100"
        >
          Deny
        </Button>
      </div>
    </div>
  );
}
