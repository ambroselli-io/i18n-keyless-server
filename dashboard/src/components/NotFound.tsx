import { Link } from '@tanstack/react-router';

export default function NotFound() {
  return (
    <div role="main" id="content" className="w-full px-4 py-24 text-center">
      <h1 className="mb-2 text-4xl font-bold">Page not found</h1>
      <p className="mb-8 text-sm font-bold">Error 404</p>
      <Link to="/" className="inline-block rounded bg-blue-600 px-4 py-2 text-white hover:bg-blue-700">
        Back to the home page
      </Link>
    </div>
  );
}
