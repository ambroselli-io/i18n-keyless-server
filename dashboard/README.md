# i18n-keyless dashboard

The product's UI: login, projects, API keys, translations, team, the MCP consent page. A
plain Vite + React SPA, served by `api-express` from the same origin (`dist/`), identical on
i18n-keyless.com and on every self-hosted instance. English only, no analytics, no Sentry.

- `npm run dev` — Vite on :1802, proxying the API paths to :1800.
- `npm run build` — writes `dist/`, which the API serves.
- `npm run typecheck`, `npm run lint`, `npm test` (vitest + Testing Library, see `src/__tests__/README.md`).

`pages/` are the screens, `components/` what they share, `router.tsx` the URL → page table.
Types come from the API through the `@api` / `~` aliases; nothing runtime is imported from it.
