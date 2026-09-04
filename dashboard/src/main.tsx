import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from '@tanstack/react-router';
import '@app/tailwind.css';
import { router } from '@app/router';
import { startSentry } from '@app/services/sentry';

// Where this instance reports errors is the instance's business, not the build's.
fetch('/instance', { headers: { Accept: 'application/json' } })
  .then((response) => response.json())
  .then((body) => startSentry(body?.data?.sentry_dsn))
  .catch(() => undefined);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
