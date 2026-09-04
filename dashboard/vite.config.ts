import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react-swc';
import tailwindcss from '@tailwindcss/vite';

/**
 * The product dashboard: a plain SPA, served by the API from the SAME origin in production
 * (`dist/` is mounted by api-express), so every request is relative and same-origin.
 *
 * In development Vite serves the app on :1802 and proxies the API paths to :1800, which
 * keeps the session cookie same-origin here too — no CORS, no `sameSite: none`.
 */
const API_PATHS = [
  '/user',
  '/users',
  '/project',
  '/translate',
  '/instance',
  '/oauth',
  '/mcp',
  '/authorize',
  '/token',
  '/register',
  '/revoke',
  '/.well-known',
  '/health',
];

export default defineConfig({
  plugins: [tailwindcss(), react()],
  resolve: {
    alias: {
      '@app': resolve(import.meta.dirname, 'src'),
      '@api': resolve(import.meta.dirname, '../api-express'),
      '~': resolve(import.meta.dirname, '../api-express/src'),
    },
  },
  server: {
    proxy: Object.fromEntries(
      API_PATHS.map((path) => [
        path,
        {
          target: 'http://localhost:1800',
          changeOrigin: false,
          // `/oauth/consent` is both a page (the browser navigates there after `/authorize`)
          // and an API call (the page POSTs the decision). Serve the navigation here, as
          // the SPA; in production the API's own fallback does the same from `dist/`.
          bypass: (req) =>
            req.method === 'GET' &&
            req.url?.startsWith('/oauth/consent') &&
            req.headers.accept?.includes('text/html')
              ? '/index.html'
              : undefined,
        },
      ]),
    ),
  },
});
