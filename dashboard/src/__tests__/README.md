# Dashboard tests

`npm test` — once. `npm run test:watch` — while working. `npm run test:coverage` — with a report.

Tests live next to what they cover (`src/pages/Login.test.tsx`). This directory holds only
the shared helpers.

## The one rule

**Assert on what the user sees and on the HTTP requests that go out. Nothing else.**

- **Mock `fetch`, never `services/api.ts`.** Mocking the API module asserts that a function
  was called; mocking `fetch` asserts which request the product sends.
- **Only `helpers/render.tsx` imports a router.** No test reads `useParams` or inspects a
  router object. That is what let this suite move from `app-tanstack` unchanged.

## Helpers

| File                  | What it gives you                                                          |
| --------------------- | -------------------------------------------------------------------------- |
| `helpers/render.tsx`  | `await renderRoute(<Screen />, { url, pattern })`, `currentPath()`.        |
| `helpers/http.ts`     | `mockRoute`, `mockNetworkFailure`, `deferred`, `requests`, `requestsFor`.  |
| `helpers/fixtures.ts` | `aProject`, `aTranslation`, `projectsPayload`, `translationsPayload`.      |
| `helpers/queries.ts`  | `visibleText` and friends, which skip the hidden copy of each table cell.  |
| `helpers/setup.ts`    | Runs automatically: jsdom gaps, `alert`, localStorage, the user store, `fetch`. |
| `api-routes.test.ts`  | Every `API.<method>({ path })` in `src/` is a route `api-express` serves (read from its source). |

An unmocked request throws and names itself, by design.
