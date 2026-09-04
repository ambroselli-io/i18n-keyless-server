import { useState, useEffect } from 'react';
import API from '@app/services/api';
import type { InstanceResponse, ProjectsResponse } from '@api/src/types/responses';
import { ArrowRightIcon } from '@heroicons/react/20/solid';
import { Link } from '@tanstack/react-router';
import NewProject from '@app/components/NewProject';
import { useMostFreshUser } from '@app/utils/get-most-fresh-user';

type Project = ProjectsResponse['data']['projects'][number];

/**
 * Pause or resume a project: a paused key answers 401 to the SDK, so the app falls back to
 * its source language. Admins only — the API refuses everyone else.
 */
function ProjectStatus({ project, isAdmin }: { project: Project; isAdmin: boolean }) {
  const [active, setActive] = useState(!project.deactivated_at);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isAdmin) return null;

  const toggle = async () => {
    setBusy(true);
    setError(null);
    const response = await API.put({
      path: '/project/status',
      headers: { Authorization: `Bearer ${project.key}` },
      body: { active: !active },
    });
    setBusy(false);
    if (!response.ok) {
      setError(response.error || 'Something went wrong');
      return;
    }
    setActive(!active);
  };

  return (
    <div className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 pt-4">
      <span className="flex items-center gap-2 text-sm text-gray-600">
        <span
          aria-hidden="true"
          className={`inline-block h-2 w-2 rounded-full ${active ? 'bg-emerald-500' : 'bg-amber-500'}`}
        />
        {active ? 'Project active' : 'Project paused'}
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={toggle}
        className={`rounded-md border-2 border-black px-3 py-1 text-sm font-bold transition-all hover:-translate-y-0.5 disabled:opacity-50 ${
          active ? 'bg-white' : 'bg-neo-green'
        }`}
      >
        {active ? 'Pause project' : 'Resume project'}
      </button>
      {error && (
        <p role="alert" className="w-full text-sm text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}

/** One project, sized like a tile: the name, its figures, and the two places to go. */
function ProjectCard({ project, isAdmin }: { project: Project; isAdmin: boolean }) {
  const name = project.app_name || 'Unnamed Project';
  const totalTokens = project.translations_llm_tokens + project.running_monthly_usage;
  return (
    <div className="flex flex-col gap-5 rounded-2xl border border-gray-200 bg-white p-6 shadow-sm transition-shadow hover:shadow-md">
      <h3 className="flex items-center gap-3 text-lg font-bold text-gray-900">
        <span
          aria-hidden="true"
          className="bg-neo-green inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-black/10 font-mono text-sm font-bold text-black"
        >
          {name.charAt(0).toUpperCase()}
        </span>
        <span className="truncate">{name}</span>
      </h3>

      <p className="text-sm text-gray-600">
        <span className="text-base font-semibold text-gray-900">{project.number_of_translations}</span>{' '}
        translations <span className="text-sm text-gray-500">({project.translations_llm_tokens} tokens)</span>
        <span className="mx-2 text-gray-300">·</span>
        <span className="text-base font-semibold text-gray-900">{totalTokens}</span> tokens total
        <span className="mx-2 text-gray-300">·</span>
        <span className="font-semibold text-gray-900">{project.running_monthly_usage}</span> this month
      </p>

      <div className="flex flex-col gap-2">
        <Link
          to="/key/$key"
          params={{ key: project.key }}
          className="group flex items-center justify-between rounded-lg bg-gray-50 px-3 py-2 text-sm transition-colors hover:bg-gray-100"
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 text-gray-600">API Key</span>
            <code className="truncate rounded border border-gray-200 bg-white px-2 py-0.5 text-xs">
              {project.key}
            </code>
          </span>
          <ArrowRightIcon className="h-4 w-4 shrink-0 text-gray-400 group-hover:text-gray-700" />
        </Link>
        <Link
          to="/translations/$key"
          params={{ key: project.key }}
          className="group flex items-center justify-between rounded-lg bg-gray-50 px-3 py-2 text-sm transition-colors hover:bg-gray-100"
        >
          <span className="text-gray-600">Translations</span>
          <ArrowRightIcon className="h-4 w-4 shrink-0 text-gray-400 group-hover:text-gray-700" />
        </Link>
      </div>

      {project.billing_url && (
        <a
          href={project.billing_url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-sm text-gray-500 underline decoration-gray-300 underline-offset-2 hover:text-gray-900"
        >
          Manage subscription
        </a>
      )}

      <ProjectStatus project={project} isAdmin={isAdmin} />
    </div>
  );
}

/**
 * The instance cannot translate yet — no AI key. An admin is one click from the fix;
 * everyone else knows whom to ask. Silent when the instance is fine, and when the API did
 * not answer (the projects' own error covers that). A missing licence is not a fault: it
 * is the free edition, and `FreeEditionBanner` says what it costs.
 */
function NotReadyBanner({ instance, isAdmin }: { instance: InstanceResponse['data'] | null; isAdmin: boolean }) {
  if (!instance || instance.ai_configured) return null;
  return (
    <div role="status" className="bg-neo-yellow/40 mb-8 rounded-lg border-2 border-black p-4">
      <p className="font-semibold">This instance is not ready to translate: no AI key.</p>
      <p className="text-sm text-gray-700">
        {isAdmin ? (
          <Link to="/settings" className="font-medium text-blue-700 underline">
            Finish the setup
          </Link>
        ) : (
          'Ask an admin of this instance to finish the setup.'
        )}
      </p>
    </div>
  );
}

/**
 * The free edition runs one project, forever, with no other limit. Shown once that one
 * project exists, because that is when the next click is refused — and never on a licensed
 * instance, which has no limit at all.
 */
function FreeEditionBanner({ instance, isAdmin }: { instance: InstanceResponse['data'] | null; isAdmin: boolean }) {
  if (!instance || instance.licensed) return null;
  if (instance.project_count < instance.free_project_limit) return null;
  return (
    <div role="status" className="mb-8 rounded-lg border-2 border-black bg-white p-4">
      <p className="font-semibold">Free edition: one project.</p>
      <p className="text-sm text-gray-700">
        Add a lifetime licence to create more —{' '}
        <a href="https://i18n-keyless.com/self-hosted" className="font-medium text-blue-700 underline">
          i18n-keyless.com/self-hosted
        </a>
        {isAdmin ? (
          <>
            . Paste it on the{' '}
            <Link to="/settings" className="font-medium text-blue-700 underline">
              settings screen
            </Link>
            .
          </>
        ) : (
          '. Ask an admin of this instance to add it.'
        )}
      </p>
    </div>
  );
}

export default function Dashboard() {
  const user = useMostFreshUser('Dashboard');
  const isAdmin = !!user?.is_admin;
  const [projects, setProjects] = useState<Array<Project>>([]);
  const [instance, setInstance] = useState<InstanceResponse['data'] | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    API.get({ path: '/instance' }).then((response) => {
      if (response.ok) setInstance(response.data);
    });
  }, []);

  useEffect(() => {
    const fetchProjects = async () => {
      try {
        const response = await API.get({ path: '/project' });
        if (response.ok) {
          setProjects(response.data.projects);
        } else {
          setError(response.error || 'Failed to fetch projects');
        }
      } catch (err) {
        setError('Failed to fetch projects');
        console.error('Error fetching projects:', err);
      } finally {
        setIsLoading(false);
      }
    };

    fetchProjects();
  }, []);

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-gray-600">Loading projects...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-red-600">{error}</div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10 md:px-6">
      <NotReadyBanner instance={instance} isAdmin={isAdmin} />
      <FreeEditionBanner instance={instance} isAdmin={isAdmin} />
      <h1 className="mb-2 text-3xl font-bold">Your Projects</h1>
      <p className="mb-8 text-sm text-gray-600">
        You have {projects.length} {projects.length === 1 ? 'project' : 'projects'}.
        {!isAdmin && projects.length === 0 && ' Ask an admin of this instance to add you to one.'}
      </p>

      <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
        {projects.map((project) => (
          <ProjectCard key={project.key} project={project} isAdmin={isAdmin} />
        ))}
        {isAdmin && (
          <div className="rounded-2xl border border-dashed border-gray-300 bg-white p-6 shadow-sm">
            <h3 className="mb-4 text-lg font-bold text-gray-900">New Project</h3>
            <NewProject />
          </div>
        )}
      </div>
    </div>
  );
}
