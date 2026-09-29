import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import API from '@app/services/api';
import { useMostFreshUser } from '@app/utils/get-most-fresh-user';
import { Button } from '@app/components/ui/button';
import type { InstanceSettingsView, SettingSource } from '@api/src/types/instance';
import type { AiProvider } from '@api/src/utils/ai-providers';

/**
 * The instance's own settings: the licence, the AI provider, the alerts, the public URL.
 * Admins only.
 *
 * This is where a ONCE install gets configured: ONCE asks for a host name and nothing else,
 * so the image boots unlicensed, the first admin lands here, and pastes the licence in.
 * Each value can also come from the environment (a `.env`, ONCE's Environment form); the
 * API says so per value and the screen shows those read-only. Every save is checked by the
 * API before it is written — a bad licence is refused with the reason, a key can be tested
 * against the provider before it is saved — and applies at once, with no restart.
 */

const PROVIDER_LABELS: Record<AiProvider, string> = {
  mistral: 'Mistral',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google',
  'openai-compatible': 'OpenAI-compatible (Ollama, Groq, Together, a proxy…)',
};

const ENV_NAMES = {
  license_key: 'LICENSE_KEY',
  ai_provider: 'AI_PROVIDER',
  ai_model: 'AI_MODEL',
  ai_api_key: 'AI_API_KEY',
  ai_base_url: 'AI_BASE_URL',
  app_url: 'APP_URL',
  alert_webhook_url: 'ALERT_WEBHOOK_URL',
} as const;

const inputClass =
  'w-full rounded-lg border border-gray-300 px-4 py-3 text-base focus:border-blue-500 focus:ring-2 focus:ring-blue-500/10 focus:outline-hidden disabled:bg-gray-100 disabled:text-gray-500';
const labelClass = 'mb-2 block text-left text-sm font-semibold text-gray-700';

type SettingsPatch = Partial<Record<keyof typeof ENV_NAMES, string>>;

export default function Settings() {
  const user = useMostFreshUser('Settings');
  const [view, setView] = useState<InstanceSettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    API.get({ path: '/instance/settings' }).then((response) => {
      if (response.ok) {
        setView(response.data);
        return;
      }
      setError(response.error || 'Could not load the settings');
    });
  }, []);

  useEffect(() => {
    if (user?.is_admin) load();
  }, [user?.is_admin, load]);

  if (!user?.is_admin) {
    return (
      <Shell title="Instance settings">
        <p role="alert" className="text-gray-700">
          Only an admin of this instance can change its settings. Ask one of them.
        </p>
      </Shell>
    );
  }

  if (error) {
    return (
      <Shell title="Instance settings">
        <p role="alert" className="text-red-600">
          {error}
        </p>
      </Shell>
    );
  }

  if (!view) {
    return (
      <Shell title="Instance settings">
        <p className="text-gray-600">Loading...</p>
      </Shell>
    );
  }

  // A licence is not needed to translate: the free edition does that. Only the AI key is.
  const ready = view.ai.configured;

  return (
    <Shell
      title={ready ? 'Instance settings' : 'Finish setting up your instance'}
      intro={
        ready ? (
          <>
            Your instance is ready.{' '}
            <Link to="/dashboard" className="font-medium text-blue-600 underline">
              Go to your projects
            </Link>
            .
          </>
        ) : (
          <>
            One thing and it translates: a key at the AI provider of your choice. It is checked before it is
            saved.
          </>
        )
      }
    >
      <LicenseSection view={view} onSaved={setView} />
      <AiSection view={view} onSaved={setView} />
      <AlertsSection view={view} onSaved={setView} />
      <UpdatesSection view={view} onSaved={setView} />
      <AppUrlSection view={view} onSaved={setView} />
    </Shell>
  );
}

function Shell({ title, intro, children }: { title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-10 md:px-6">
      <h1 className="mb-2 text-3xl font-bold">{title}</h1>
      {intro ? <p className="mb-8 text-gray-600">{intro}</p> : null}
      <div className="flex flex-col gap-8">{children}</div>
    </div>
  );
}

/** One group of settings with its own form and its own Save: a mistake in one never blocks the others. */
function Section({
  id,
  title,
  status,
  children,
  onSubmit,
  saveLabel,
  busy,
  error,
  saved,
  locked,
}: {
  id: string;
  title: string;
  status?: ReactNode;
  children: ReactNode;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  saveLabel: string;
  busy: boolean;
  error: string | null;
  saved: boolean;
  /** Every field is owned by the environment: nothing to save here. */
  locked: boolean;
}) {
  return (
    <form
      onSubmit={onSubmit}
      aria-labelledby={`settings-${id}`}
      className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm"
    >
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h2 id={`settings-${id}`} className="text-xl font-bold">
          {title}
        </h2>
        {status}
      </div>
      <div className="flex flex-col gap-5">{children}</div>
      {error ? (
        <p role="alert" className="mt-4 text-sm text-red-600">
          {error}
        </p>
      ) : null}
      {saved ? (
        <p role="status" className="mt-4 text-sm text-emerald-700">
          Saved. It applies now, no restart needed.
        </p>
      ) : null}
      {!locked ? (
        <Button
          type="submit"
          disabled={busy}
          className="special-shadow bg-neo-yellow hover:bg-neo-yellow/90 mt-6 rotate-1 transform font-medium text-black transition-all hover:-translate-y-0.5"
        >
          {busy ? 'Saving...' : saveLabel}
        </Button>
      ) : null}
    </form>
  );
}

function Badge({ tone, children }: { tone: 'ok' | 'warn' | 'bad'; children: ReactNode }) {
  const colors = {
    ok: 'bg-emerald-100 text-emerald-800',
    warn: 'bg-amber-100 text-amber-800',
    bad: 'bg-red-100 text-red-800',
  }[tone];
  return <span className={`rounded-full px-3 py-1 text-sm font-semibold ${colors}`}>{children}</span>;
}

/** The note under a field the environment owns. */
function EnvNote({ source, name }: { source: SettingSource; name: string }) {
  if (source !== 'env') return null;
  return (
    <p className="mt-1 text-xs text-gray-500">
      Set by the environment (<code>{name}</code>). Change it there — in your <code>.env</code>, or in ONCE
      under Settings → Environment — and restart.
    </p>
  );
}

function useSave(onSaved: (view: InstanceSettingsView) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const save = async (patch: SettingsPatch) => {
    setBusy(true);
    setError(null);
    setSaved(false);
    const response = await API.put({ path: '/instance/settings', body: patch });
    setBusy(false);
    if (response.ok) {
      onSaved(response.data);
      setSaved(true);
      return true;
    }
    setError(response.error || 'Something went wrong');
    return false;
  };
  return { busy, error, saved, save };
}

function field(form: HTMLFormElement, name: string) {
  return (form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | null)?.value ?? '';
}

function LicenseSection({
  view,
  onSaved,
}: {
  view: InstanceSettingsView;
  onSaved: (view: InstanceSettingsView) => void;
}) {
  const { license } = view;
  const { busy, error, saved, save } = useSave(onSaved);
  const locked = license.source === 'env';
  const [key, setKey] = useState('');

  const status =
    license.status === 'ok' ? (
      <Badge tone="ok">Licensed to {license.email}</Badge>
    ) : license.status === 'invalid' ? (
      <Badge tone="bad">Invalid licence</Badge>
    ) : (
      <Badge tone="warn">Free edition</Badge>
    );

  return (
    <Section
      id="license"
      title="Licence"
      status={status}
      saveLabel="Save the licence"
      busy={busy}
      error={error}
      saved={saved}
      locked={locked}
      onSubmit={async (event) => {
        event.preventDefault();
        if (await save({ license_key: key })) setKey('');
      }}
    >
      <p className="text-sm text-gray-600">
        The product is fully free with unlimited projects. You like it? Tip me —{' '}
        <a href="https://i18n-keyless.com/self-hosted" className="text-blue-600 underline">
          i18n-keyless.com/self-hosted
        </a>
        . It starts with <code>ik1.</code> and is emailed to you after the purchase. It is checked here,
        offline: your server never calls home.
      </p>
      <div>
        <label htmlFor="license_key" className={labelClass}>
          Licence key
        </label>
        <input
          id="license_key"
          name="license_key"
          className={`${inputClass} font-mono text-sm`}
          placeholder={license.preview ? `${license.preview} — paste a new one to replace it` : 'ik1.…'}
          value={key}
          onChange={(event) => setKey(event.target.value)}
          disabled={locked || busy}
          required={!locked}
          autoComplete="off"
          spellCheck={false}
        />
        <EnvNote source={license.source} name={ENV_NAMES.license_key} />
        {license.status === 'invalid' && !locked ? (
          <p className="mt-1 text-xs text-red-600">{license.error}</p>
        ) : null}
      </div>
    </Section>
  );
}

function AiSection({
  view,
  onSaved,
}: {
  view: InstanceSettingsView;
  onSaved: (view: InstanceSettingsView) => void;
}) {
  const { ai } = view;
  const { busy, error, saved, save } = useSave(onSaved);
  const [provider, setProvider] = useState<AiProvider>(ai.provider);
  const [check, setCheck] = useState<{ status: 'idle' | 'busy' | 'ok' | 'error'; text: string }>({
    status: 'idle',
    text: '',
  });
  const locked = Object.values(ai.sources).every((source) => source === 'env');

  /** What is typed, as the API takes it. An empty key means "keep the saved one". */
  const read = (form: HTMLFormElement): SettingsPatch => {
    const patch: SettingsPatch = {};
    if (ai.sources.provider !== 'env') patch.ai_provider = field(form, 'ai_provider');
    if (ai.sources.model !== 'env') patch.ai_model = field(form, 'ai_model');
    if (ai.sources.api_key !== 'env') {
      const key = field(form, 'ai_api_key');
      if (key) patch.ai_api_key = key;
    }
    if (ai.sources.base_url !== 'env') patch.ai_base_url = field(form, 'ai_base_url');
    return patch;
  };

  const test = async (form: HTMLFormElement) => {
    setCheck({ status: 'busy', text: '' });
    const response = await API.post({ path: '/instance/settings/ai-check', body: read(form) });
    if (response.ok) {
      setCheck({ status: 'ok', text: `${response.data.model_id} answered: “${response.data.reply}”` });
    } else {
      setCheck({ status: 'error', text: response.error || 'Something went wrong' });
    }
  };

  return (
    <Section
      id="ai"
      title="AI provider"
      status={
        ai.refusal ? (
          <Badge tone="bad">Refused by the provider</Badge>
        ) : ai.configured ? (
          <Badge tone="ok">{`${ai.provider} / ${ai.model}`}</Badge>
        ) : (
          <Badge tone="warn">No API key yet</Badge>
        )
      }
      saveLabel="Save the AI settings"
      busy={busy}
      error={error}
      saved={saved}
      locked={locked}
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        if (await save(read(form))) {
          (form.elements.namedItem('ai_api_key') as HTMLInputElement | null)?.form?.reset();
          setCheck({ status: 'idle', text: '' });
        }
      }}
    >
      <p className="text-sm text-gray-600">
        Translations are made by the model you choose, on your own account. A whole app costs cents.
      </p>
      {ai.refusal ? (
        <div role="alert" className="rounded-lg border-2 border-red-700 bg-red-50 p-3 text-sm">
          <p className="font-semibold text-red-800">
            The provider refused the last translation, on {new Date(ai.refusal.at).toLocaleString()}:
          </p>
          <p className="mt-1 font-mono break-words text-red-900">{ai.refusal.message}</p>
          <p className="mt-2 text-gray-700">
            New texts stay untranslated until it is fixed: add credits or change the key at your provider,
            then test it below. This message clears at the next translation that succeeds.
          </p>
        </div>
      ) : null}
      <div>
        <label htmlFor="ai_provider" className={labelClass}>
          Provider
        </label>
        <select
          id="ai_provider"
          name="ai_provider"
          className={inputClass}
          value={provider}
          onChange={(event) => setProvider(event.target.value as AiProvider)}
          disabled={ai.sources.provider === 'env' || busy}
        >
          {ai.providers.map((option) => (
            <option key={option} value={option}>
              {PROVIDER_LABELS[option] ?? option}
            </option>
          ))}
        </select>
        <EnvNote source={ai.sources.provider} name={ENV_NAMES.ai_provider} />
      </div>
      <div>
        <label htmlFor="ai_model" className={labelClass}>
          Model
        </label>
        <input
          id="ai_model"
          name="ai_model"
          className={inputClass}
          defaultValue={ai.sources.model === 'none' ? '' : ai.model}
          placeholder={`${ai.default_models[provider]} (the default)`}
          disabled={ai.sources.model === 'env' || busy}
          autoComplete="off"
          spellCheck={false}
        />
        <EnvNote source={ai.sources.model} name={ENV_NAMES.ai_model} />
      </div>
      <div>
        <label htmlFor="ai_api_key" className={labelClass}>
          API key
        </label>
        <input
          id="ai_api_key"
          name="ai_api_key"
          type="password"
          className={`${inputClass} font-mono text-sm`}
          placeholder={
            ai.key_preview ? `${ai.key_preview} — leave empty to keep it` : 'the key at your provider'
          }
          disabled={ai.sources.api_key === 'env' || busy}
          autoComplete="off"
        />
        <EnvNote source={ai.sources.api_key} name={ENV_NAMES.ai_api_key} />
        {provider === 'openai-compatible' ? (
          <p className="mt-1 text-xs text-gray-500">Optional for a local server such as Ollama.</p>
        ) : null}
      </div>
      {provider === 'openai-compatible' || ai.base_url ? (
        <div>
          <label htmlFor="ai_base_url" className={labelClass}>
            Base URL
          </label>
          <input
            id="ai_base_url"
            name="ai_base_url"
            className={inputClass}
            defaultValue={ai.base_url ?? ''}
            placeholder="http://localhost:11434/v1"
            disabled={ai.sources.base_url === 'env' || busy}
            autoComplete="off"
            spellCheck={false}
          />
          <EnvNote source={ai.sources.base_url} name={ENV_NAMES.ai_base_url} />
        </div>
      ) : null}
      {!locked ? (
        <div>
          <button
            type="button"
            disabled={busy || check.status === 'busy'}
            onClick={(event) => test(event.currentTarget.form as HTMLFormElement)}
            className="rounded-md border-2 border-black bg-white px-3 py-1 text-sm font-bold transition-all hover:-translate-y-0.5 disabled:opacity-50"
          >
            {check.status === 'busy' ? 'Asking the provider...' : 'Test the key'}
          </button>
          {check.status === 'ok' ? (
            <p role="status" className="mt-2 text-sm text-emerald-700">
              It works: {check.text}
            </p>
          ) : null}
          {check.status === 'error' ? (
            <p role="alert" className="mt-2 text-sm text-red-600">
              {check.text}
            </p>
          ) : null}
        </div>
      ) : null}
    </Section>
  );
}

/**
 * Where the instance says so when the AI provider starts refusing the translations (a wrong
 * key, no credits) and when it answers again: one POST per change, to a URL the admin
 * already watches. Free on both sides.
 */
function AlertsSection({
  view,
  onSaved,
}: {
  view: InstanceSettingsView;
  onSaved: (view: InstanceSettingsView) => void;
}) {
  const { alerts } = view;
  const { busy, error, saved, save } = useSave(onSaved);
  const locked = alerts.source === 'env';
  const [check, setCheck] = useState<{ status: 'idle' | 'busy' | 'ok' | 'error'; text: string }>({
    status: 'idle',
    text: '',
  });

  const test = async (form: HTMLFormElement) => {
    setCheck({ status: 'busy', text: '' });
    const response = await API.post({
      path: '/instance/settings/alert-check',
      body: { alert_webhook_url: field(form, 'alert_webhook_url') },
    });
    setCheck(
      response.ok
        ? { status: 'ok', text: '' }
        : { status: 'error', text: response.error || 'Something went wrong' },
    );
  };

  return (
    <Section
      id="alerts"
      title="Alerts"
      status={alerts.webhook_preview ? <Badge tone="ok">On</Badge> : <Badge tone="warn">Off</Badge>}
      saveLabel="Save the alerts"
      busy={busy}
      error={error}
      saved={saved}
      locked={locked}
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const url = field(form, 'alert_webhook_url');
        // An empty field keeps the saved URL; "Turn off" clears it.
        if (url && (await save({ alert_webhook_url: url }))) {
          form.reset();
          setCheck({ status: 'idle', text: '' });
        }
      }}
    >
      <p className="text-sm text-gray-600">
        Get a message when your AI provider refuses the translations — a wrong key, no credits left — and when
        it works again. Paste a Slack or Discord webhook, an{' '}
        <a
          href="https://ntfy.sh"
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 underline"
        >
          ntfy.sh
        </a>{' '}
        topic URL for a free push to your phone, or any URL that takes a JSON POST.
      </p>
      <div>
        <label htmlFor="alert_webhook_url" className={labelClass}>
          Webhook URL
        </label>
        <input
          id="alert_webhook_url"
          name="alert_webhook_url"
          type="url"
          className={`${inputClass} font-mono text-sm`}
          placeholder={
            alerts.webhook_preview
              ? `${alerts.webhook_preview} — leave empty to keep it`
              : 'https://ntfy.sh/your-secret-topic'
          }
          disabled={locked || busy}
          autoComplete="off"
          spellCheck={false}
        />
        <EnvNote source={alerts.source} name={ENV_NAMES.alert_webhook_url} />
      </div>
      {!locked ? (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={busy || check.status === 'busy'}
            onClick={(event) => test(event.currentTarget.form as HTMLFormElement)}
            className="rounded-md border-2 border-black bg-white px-3 py-1 text-sm font-bold transition-all hover:-translate-y-0.5 disabled:opacity-50"
          >
            {check.status === 'busy' ? 'Sending...' : 'Send a test alert'}
          </button>
          {alerts.webhook_preview ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => save({ alert_webhook_url: '' })}
              className="text-sm font-medium text-gray-600 underline"
            >
              Turn off
            </button>
          ) : null}
          {check.status === 'ok' ? (
            <p role="status" className="w-full text-sm text-emerald-700">
              Sent. Check that it arrived.
            </p>
          ) : null}
          {check.status === 'error' ? (
            <p role="alert" className="w-full text-sm text-red-600">
              {check.text}
            </p>
          ) : null}
        </div>
      ) : null}
    </Section>
  );
}

/**
 * Product-update emails from the maintainer: security and bug fixes. Opt-in, confirmed by
 * a link (double opt-in); the address goes to the maintainer and nowhere else.
 */
function UpdatesSection({
  view,
  onSaved,
}: {
  view: InstanceSettingsView;
  onSaved: (view: InstanceSettingsView) => void;
}) {
  const { updates } = view;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const call = async (
    request: Promise<{ ok: boolean; data: InstanceSettingsView | null; error?: string }>,
  ) => {
    setBusy(true);
    setError(null);
    const response = await request;
    setBusy(false);
    if (response.ok && response.data) onSaved(response.data);
    else setError(response.error || 'Something went wrong');
  };
  const subscribe = (email: string) => call(API.post({ path: '/instance/updates', body: { email } }));
  const unsubscribe = () => call(API.delete({ path: '/instance/updates' }));

  const status = {
    none: <Badge tone="warn">Off</Badge>,
    pending: <Badge tone="warn">Waiting for your confirmation</Badge>,
    confirmed: <Badge tone="ok">On</Badge>,
    unknown: <Badge tone="warn">On, unconfirmed</Badge>,
  }[updates.status];

  return (
    <section
      aria-labelledby="settings-updates"
      className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm"
    >
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h2 id="settings-updates" className="text-xl font-bold">
          Product updates
        </h2>
        {status}
      </div>
      <p className="text-sm text-gray-600">
        Get notified of important updates for the product, like security updates or bug fixes. A few emails a
        year, no marketing. Your address goes to the maintainer of i18n-keyless and nowhere else.
      </p>
      {updates.email ? (
        <div className="mt-4 flex flex-col gap-3 text-sm">
          {updates.status === 'pending' ? (
            <p role="status">
              We sent a confirmation link to <strong>{updates.email}</strong>. Click it to start the emails.
            </p>
          ) : updates.status === 'unknown' ? (
            <p role="status">
              Subscribed as <strong>{updates.email}</strong>. The maintainer&apos;s server did not answer, so
              the confirmation cannot be checked right now.
            </p>
          ) : (
            <p role="status">
              Subscribed as <strong>{updates.email}</strong>.
            </p>
          )}
          <div className="flex flex-wrap gap-4">
            {updates.status === 'pending' ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => subscribe(updates.email!)}
                className="font-medium text-blue-600 underline disabled:opacity-50"
              >
                Send the link again
              </button>
            ) : null}
            <button
              type="button"
              disabled={busy}
              onClick={unsubscribe}
              className="font-medium text-gray-600 underline disabled:opacity-50"
            >
              Unsubscribe
            </button>
          </div>
        </div>
      ) : (
        <form
          className="mt-4 flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void subscribe(field(event.currentTarget, 'updates_email'));
          }}
        >
          <div className="min-w-64 flex-1">
            <label htmlFor="updates_email" className={labelClass}>
              Email
            </label>
            <input
              id="updates_email"
              name="updates_email"
              type="email"
              required
              className={inputClass}
              placeholder="you@example.com"
              disabled={busy}
              autoComplete="email"
            />
          </div>
          <Button
            type="submit"
            disabled={busy}
            className="special-shadow bg-neo-yellow hover:bg-neo-yellow/90 font-medium text-black"
          >
            {busy ? 'Sending...' : 'Subscribe'}
          </Button>
        </form>
      )}
      {error ? (
        <p role="alert" className="mt-4 text-sm text-red-600">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function AppUrlSection({
  view,
  onSaved,
}: {
  view: InstanceSettingsView;
  onSaved: (view: InstanceSettingsView) => void;
}) {
  const { app_url } = view;
  const { busy, error, saved, save } = useSave(onSaved);
  const locked = app_url.source === 'env';
  // The address the browser is on right now: the natural value, and the one to compare with.
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const suggested = app_url.suggested ?? origin;
  const unset = app_url.source === 'none';
  const mismatch = !unset && !!origin && app_url.effective !== origin;
  // The form opens on its own only when something is wrong: no URL yet, or one that is not
  // the address in the location bar. Otherwise the panel is a line and a "Change" link —
  // an admin on the right URL has nothing to confirm.
  const [editing, setEditing] = useState(unset || mismatch);

  const badge = <Badge tone={unset ? 'warn' : mismatch ? 'warn' : 'ok'}>{app_url.effective}</Badge>;

  if (!editing) {
    return (
      <section
        aria-labelledby="settings-app-url"
        className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm"
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 id="settings-app-url" className="text-xl font-bold">
            Public URL
          </h2>
          {badge}
        </div>
        <p className="text-sm text-gray-600">
          {app_url.source === 'file' ? 'Learnt from your first sign-in. ' : ''}
          Used in the invitation links and by MCP clients.
          {mismatch ? (
            <>
              {' '}
              You are on <code>{origin}</code> right now.
            </>
          ) : null}
        </p>
        <EnvNote source={app_url.source} name={ENV_NAMES.app_url} />
        {!locked ? (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="mt-4 text-sm font-medium text-blue-600 underline"
          >
            Change
          </button>
        ) : null}
      </section>
    );
  }

  return (
    <Section
      id="app-url"
      title="Public URL"
      status={badge}
      saveLabel="Save the URL"
      busy={busy}
      error={error}
      saved={saved}
      locked={locked}
      onSubmit={async (event) => {
        event.preventDefault();
        if (await save({ app_url: field(event.currentTarget, 'app_url') })) setEditing(false);
      }}
    >
      {mismatch ? (
        <p role="alert" className="text-sm text-amber-800">
          You opened this dashboard on <code>{origin}</code>, but the instance thinks it lives at{' '}
          <code>{app_url.effective}</code>. Invitation links and MCP clients use the latter. If you moved the
          instance, save the new address.
        </p>
      ) : (
        <p className="text-sm text-gray-600">
          The address people open this dashboard on. It goes into the invitation links, it is the address MCP
          clients see, and it decides whether the session cookie is <code>secure</code>.
        </p>
      )}
      <div>
        <label htmlFor="app_url" className={labelClass}>
          URL
        </label>
        <input
          id="app_url"
          name="app_url"
          type="url"
          className={inputClass}
          defaultValue={mismatch ? origin : (app_url.value ?? suggested)}
          placeholder={suggested || 'https://i18n.example.com'}
          disabled={locked || busy}
          required={!locked}
          autoComplete="off"
          spellCheck={false}
        />
        <EnvNote source={app_url.source} name={ENV_NAMES.app_url} />
      </div>
    </Section>
  );
}
