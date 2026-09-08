import McpCard from '@app/components/McpCard';

/**
 * How to connect an agent, on its own page.
 *
 * It used to be a button on every project's translation page, which was a lie about its
 * scope: the card carries no key and names no project — the agent gets its own OAuth login
 * and picks the project on the consent screen. So it belongs in the top bar, next to Docs,
 * and not inside a project.
 */
export default function AgentSetup() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 md:px-6">
      <h1 className="mb-6 text-3xl font-bold">Use i18n-keyless from your agent</h1>
      <McpCard />
    </div>
  );
}
