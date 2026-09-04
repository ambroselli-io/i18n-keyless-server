import { useLocation } from '@tanstack/react-router';

export default function UnexpectedError({ resetErrorBoundary }: { resetErrorBoundary: () => void }) {
  const location = useLocation();
  return (
    <main role="main" id="content">
      <div className="mx-auto w-full px-4">
        <div className="my-12 grid place-items-center md:my-16">
          <div className="w-full py-0 md:w-1/2">
            <h1 className="text-4xl font-bold">Unexpected error</h1>
            <p className="mb-3 text-sm font-bold">Error 500</p>
            <p className="mb-5 text-sm">
              Something went wrong on <code className="font-mono">{location.pathname}</code>. Refresh the
              page, or try again in a moment.
            </p>
            <button
              type="button"
              className="rounded bg-blue-600 px-4 py-2 text-white hover:bg-blue-700"
              onClick={resetErrorBoundary}
            >
              Back to the home page
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
