import { useState } from 'react';
import {
  LLMS_TXT_URL,
  aiPrompt,
  aiTargets,
  type AiTarget,
  type SampleLanguages,
} from '@app/utils/code-samples';

export default function AiPromptCard({ apiKey, languages }: { apiKey: string; languages?: SampleLanguages }) {
  const [target, setTarget] = useState<AiTarget>('react');
  const [copied, setCopied] = useState(false);
  const [copiedDocs, setCopiedDocs] = useState(false);

  const prompt = aiPrompt(apiKey, target, languages);

  const copy = (text: string, setter: (value: boolean) => void) => {
    navigator.clipboard.writeText(text).then(() => {
      setter(true);
      setTimeout(() => setter(false), 2000);
    });
  };

  return (
    <section
      aria-labelledby="install-with-ai-title"
      className="special-shadow overflow-hidden rounded-xl border-4 border-black bg-white"
    >
      <header className="bg-neo-yellow flex flex-wrap items-center gap-3 border-b-4 border-black px-6 py-4">
        <span aria-hidden="true" className="text-3xl">
          ✨
        </span>
        <div>
          <h2 id="install-with-ai-title" className="text-2xl font-extrabold text-black md:text-3xl">
            Install with AI — the 1 minute way
          </h2>
          <p className="text-sm font-medium text-black/70">
            Copy the prompt, paste it into Claude Code, Cursor, Copilot or Windsurf. It does the whole setup.
          </p>
        </div>
      </header>

      <div className="p-6">
        <div role="tablist" aria-label="Choose your platform" className="mb-4 flex flex-wrap gap-2">
          {aiTargets.map((item) => {
            const selected = item.value === target;
            return (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setTarget(item.value)}
                className={`rounded-md border-2 border-black px-4 py-2 text-sm font-bold transition-all ${
                  selected
                    ? 'special-shadow bg-neo-blue text-black'
                    : 'bg-white text-gray-600 hover:-translate-y-0.5 hover:bg-gray-100'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="relative">
          <pre className="max-h-64 overflow-y-auto rounded-md border-2 border-black bg-gray-900 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-yellow-300">
            {prompt}
          </pre>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute right-1 bottom-1 left-1 h-12 rounded-b-md bg-gradient-to-t from-gray-900 to-transparent"
          />
        </div>

        <button
          type="button"
          onClick={() => copy(prompt, setCopied)}
          className={`special-shadow mt-5 flex w-full items-center justify-center gap-3 rounded-md border-4 border-black px-6 py-5 text-xl font-extrabold transition-all hover:-translate-y-0.5 ${
            copied ? 'bg-neo-green text-black' : 'bg-black text-white hover:bg-gray-800'
          }`}
        >
          {copied ? (
            <>
              <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7" />
              </svg>
              Prompt copied — paste it into your AI editor
            </>
          ) : (
            <>
              <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                />
              </svg>
              Copy the AI prompt
            </>
          )}
        </button>
        <p className="mt-2 text-center text-sm text-gray-600">
          Your API key is already inside the prompt. Nothing else to fill in.
        </p>

        <div className="mt-6 flex flex-wrap items-center gap-3 rounded-md border-2 border-dashed border-black/30 bg-gray-50 p-4">
          <p className="flex-1 text-sm text-gray-700">
            Your assistant wants more context? The whole documentation is one Markdown file at{' '}
            <a
              href={LLMS_TXT_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="font-mono font-bold text-gray-900 underline"
            >
              {LLMS_TXT_URL}
            </a>
          </p>
          <button
            type="button"
            onClick={() => copy(LLMS_TXT_URL, setCopiedDocs)}
            className="rounded-md border-2 border-black bg-white px-4 py-2 text-sm font-bold text-black transition-all hover:-translate-y-0.5 hover:bg-gray-100"
          >
            {copiedDocs ? 'Link copied!' : 'Copy the docs link'}
          </button>
        </div>
      </div>
    </section>
  );
}
