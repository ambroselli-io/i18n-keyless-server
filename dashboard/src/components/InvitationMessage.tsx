import { useState } from 'react';

export interface Invitation {
  email: string;
  url: string;
  message: string;
}

/**
 * The product sends no email. When a member is added, the API hands back the invitation —
 * the login link and a ready-to-send message — and this shows it with a copy button. The
 * person who invited sends it from their own mailbox, chat, or wherever they talk.
 */
export default function InvitationMessage({ invitation }: { invitation: Invitation }) {
  const [copied, setCopied] = useState(false);

  const copy = () => {
    navigator.clipboard.writeText(invitation.message).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <div role="status" className="rounded-md border-2 border-black bg-[#FFC900]/20 p-4">
      <p className="mb-2 text-sm font-semibold text-gray-800">
        Send this to {invitation.email} — from your own mailbox, we send nothing:
      </p>
      <pre className="overflow-x-auto rounded-md bg-gray-900 p-3 font-mono text-xs whitespace-pre-wrap text-yellow-300">
        {invitation.message}
      </pre>
      <button
        type="button"
        onClick={copy}
        className="mt-3 rounded-md border-2 border-black bg-white px-4 py-2 text-sm font-bold text-black transition-all hover:-translate-y-0.5 hover:bg-gray-100"
      >
        {copied ? 'Copied!' : 'Copy the message'}
      </button>
    </div>
  );
}
