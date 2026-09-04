import { useState } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import CodeBloc from '@app/components/CodeBloc';
import AiPromptCard from '@app/components/AiPromptCard';
import McpCard from '@app/components/McpCard';
import LanguagesModal, { type ProjectLanguages } from '@app/components/LanguagesModal';
import { basicSetup } from '@app/utils/code-samples';
import { languageName } from '@app/utils/languages';

export default function ActivatedKey() {
  // `strict: false` keeps this component readable by any router that mounts it at a
  // path carrying a `$key` segment, which is what the test harness does.
  const { key } = useParams({ strict: false });
  // Open on arrival: this is the first screen of the product, and the setup snippets below
  // are only right once the project knows which languages it speaks.
  const [showLanguages, setShowLanguages] = useState(true);
  const [languages, setLanguages] = useState<ProjectLanguages | null>(null);

  return (
    <div className="min-h-screen bg-gray-50 p-8">
      <LanguagesModal
        apiKey={key!}
        show={showLanguages}
        onClose={() => setShowLanguages(false)}
        onSaved={setLanguages}
        intro="Pick the language you write your app in, and the languages you want it shipped in. You can change the list later — the language you write in is frozen as soon as you have one translation."
      />
      <div className="mx-auto max-w-4xl">
        <nav aria-label="Project" className="mb-6 flex flex-wrap gap-3 text-sm">
          <Link
            to="/dashboard"
            className="rounded-md border border-gray-300 bg-white px-3 py-1.5 font-medium text-gray-700 hover:bg-gray-100"
          >
            ← Dashboard
          </Link>
          <Link
            to="/translations/$key"
            params={{ key: key! }}
            className="rounded-md border border-gray-300 bg-white px-3 py-1.5 font-medium text-gray-700 hover:bg-gray-100"
          >
            Translations →
          </Link>
        </nav>
        <h1 className="mb-4 text-4xl font-bold text-gray-900">Welcome to i18n-keyless! 🚀</h1>
        <p className="mb-8 font-mono text-lg text-gray-700">Your API key is: {key}</p>

        <div className="flex flex-col gap-8">
          <div className="flex flex-wrap items-center gap-4 rounded-lg border-2 border-gray-200 bg-white p-6 shadow-md">
            <div className="flex-1">
              <h2 className="text-2xl font-semibold text-gray-800">Your languages</h2>
              <p className="mt-1 text-gray-600">
                {languages?.primaryLanguage
                  ? `You write in ${languageName(languages.primaryLanguage)} and ship ${
                      languages.supportedLanguages.filter((code) => code !== languages.primaryLanguage).length
                    } other languages.`
                  : 'Tell us which language you write in, and which ones you want to ship.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowLanguages(true)}
              className="special-shadow bg-neo-green hover:bg-neo-green/90 focus:ring-neo-green -rotate-1 transform rounded-md border-2 border-black px-4 py-2 font-bold text-black focus:ring-2 focus:ring-offset-2 focus:outline-hidden"
            >
              {languages?.primaryLanguage ? 'Change my languages' : 'Choose my languages'}
            </button>
          </div>

          {/* AI Block — the fastest path, so it comes first */}
          <AiPromptCard
            apiKey={key!}
            languages={{
              primary: languages?.primaryLanguage,
              supported: languages?.supportedLanguages,
            }}
          />

          {/* The agent path: no key to copy, the agent logs in on its own */}
          <McpCard />

          {/* Manual Block */}
          <div className="rounded-lg border-2 border-gray-200 bg-white p-6 shadow-md">
            <h2 className="mb-1 text-2xl font-semibold text-gray-800">Or install it by hand</h2>
            <p className="mb-6 text-gray-600">It takes 5 minutes. Pick your package manager.</p>

            <div className="flex flex-col space-y-2">
              <CodeBloc>npm install i18n-keyless-react</CodeBloc>
              <CodeBloc>bun install i18n-keyless-react</CodeBloc>
              <CodeBloc>pnpm install i18n-keyless-react</CodeBloc>
              <CodeBloc>yarn add i18n-keyless-react</CodeBloc>
            </div>

            <h3 className="mt-8 mb-4 text-xl font-semibold text-gray-800">Basic setup</h3>
            <CodeBloc>{basicSetup(key!, languages?.primaryLanguage, languages?.supportedLanguages)}</CodeBloc>

            <p className="mt-6 text-gray-700">
              The whole documentation and setup guide is at
              <br />
              <a
                href={`https://docs.i18n-keyless.com/docs/quick-setup?apiKey=${key}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-gray-600 underline hover:text-gray-900"
              >
                https://docs.i18n-keyless.com/docs/quick-setup?apiKey={key}
              </a>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
