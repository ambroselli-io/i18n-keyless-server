import useUser from '@app/zustand/user';

/**
 * The API answers "Project not found" for a key that exists but is not linked to the
 * signed-in account — the one case a customer hits by themselves: they bought a project
 * with one address while this browser is signed in with another, and the shop sent them
 * straight to `/key/<key>`. Name the account, so the fix (sign out, sign in as the buyer)
 * is obvious. Every other error is shown as the API phrased it.
 */
export const PROJECT_NOT_FOUND = 'Project not found';

export default function ProjectError({ error, className }: { error: string | null; className?: string }) {
  const email = useUser((state) => state.user?.email);
  if (!error) return null;
  return (
    <div className={className ?? 'text-sm text-red-600'}>
      <div>{error}</div>
      {error === PROJECT_NOT_FOUND && email && (
        <p className="mt-1 text-gray-700">
          You are signed in as <span className="font-semibold">{email}</span>, and this project is not linked
          to that account. If you set it up with another email address, sign out and sign in with that one.
        </p>
      )}
    </div>
  );
}
