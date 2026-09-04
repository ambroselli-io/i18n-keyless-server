import { useState } from 'react';
import { mcpAddCommand, mcpJsonConfig, mcpUrl } from '@app/utils/code-samples';

/**
 * How to hand the project to the user's own agent.
 *
 * Deliberately carries no key: the agent gets its own login through OAuth the first time it
 * calls the server, bound to one user and one project and revocable on its own. The card is
 * the same on every project page for that reason — there is nothing project-specific to
 * fill in.
 */
export default function McpCard() {
  const [copiedCommand, setCopiedCommand] = useState(false);
  const [copiedJson, setCopiedJson] = useState(false);

  const copy = (text: string, setter: (value: boolean) => void) => {
    navigator.clipboard.writeText(text).then(() => {
      setter(true);
      setTimeout(() => setter(false), 2000);
    });
  };

  return (
    <section
      aria-labelledby="mcp-card-title"
      className="special-shadow overflow-hidden rounded-xl border-4 border-black bg-white"
    >
      <header className="bg-neo-blue flex flex-wrap items-center gap-3 border-b-4 border-black px-6 py-4">
        <span aria-hidden="true" className="text-3xl">
          🤖
        </span>
        <div>
          <h2 id="mcp-card-title" className="text-2xl font-extrabold text-black md:text-3xl">
            Operate it from your agent
          </h2>
          <p className="text-sm font-medium text-black/70">
            Your agent gets its own login through OAuth the first time it connects. No key to paste, nothing
            to protect.
          </p>
        </div>
      </header>

      <div className="p-6">
        <h3 className="mb-2 text-lg font-bold text-gray-900">Claude Code</h3>
        <pre className="overflow-x-auto rounded-md border-2 border-black bg-gray-900 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-yellow-300">
          {mcpAddCommand()}
        </pre>
        <button
          type="button"
          onClick={() => copy(mcpAddCommand(), setCopiedCommand)}
          className={`special-shadow mt-4 flex w-full items-center justify-center gap-3 rounded-md border-4 border-black px-6 py-4 text-lg font-extrabold transition-all hover:-translate-y-0.5 ${
            copiedCommand ? 'bg-neo-green text-black' : 'bg-black text-white hover:bg-gray-800'
          }`}
        >
          {copiedCommand ? 'Command copied — run it in your terminal' : 'Copy the connect command'}
        </button>

        <h3 className="mt-8 mb-2 text-lg font-bold text-gray-900">
          Cursor, Windsurf, Codex and every other client
        </h3>
        <p className="mb-2 text-sm text-gray-600">
          Any client that speaks HTTP MCP can use the same server at{' '}
          <code className="font-mono font-bold text-gray-900">{mcpUrl()}</code>. Paste this into its MCP
          configuration:
        </p>
        <pre className="overflow-x-auto rounded-md border-2 border-black bg-gray-900 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-yellow-300">
          {mcpJsonConfig()}
        </pre>
        <button
          type="button"
          onClick={() => copy(mcpJsonConfig(), setCopiedJson)}
          className="mt-3 rounded-md border-2 border-black bg-white px-4 py-2 text-sm font-bold text-black transition-all hover:-translate-y-0.5 hover:bg-gray-100"
        >
          {copiedJson ? 'JSON copied!' : 'Copy the JSON'}
        </button>

        <p className="mt-6 text-sm text-gray-600">
          Then ask your agent to call <code className="font-mono font-bold">get_started</code>: it answers
          with this project's key and languages already filled in, and can list, fix and add translations from
          there.
        </p>
      </div>
    </section>
  );
}
