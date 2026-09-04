import { useState } from 'react';

export default function CodeBloc({ noCopy, children }: { noCopy?: boolean; children: string }) {
  const [copiedButton, setCopiedButton] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(children).then(() => {
      setCopiedButton(true);
      setTimeout(() => {
        setCopiedButton(false);
      }, 2000);
    });
  };

  return (
    <pre className="relative overflow-x-auto rounded-md bg-gray-900 p-4 font-mono text-sm text-yellow-300">
      {!noCopy && (
        <button
          onClick={handleCopy}
          className="absolute top-2 right-2 flex items-center gap-2 rounded-md bg-gray-100 px-4 py-2 text-sm text-gray-600 transition-colors hover:bg-gray-200"
        >
          {copiedButton ? (
            <>
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7" />
              </svg>
              Copied!
            </>
          ) : (
            <>
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                />
              </svg>
              Copy
            </>
          )}
        </button>
      )}
      {children}
    </pre>
  );
}
