# i18n-keyless

Keyless internationalisation: your source string is the key. The SDK sends the sentence
as written, the API translates it with the AI provider of your choice, caches it, and
serves every language from one dictionary. No JSON files, no keys to invent, no
translation step in the release.

This repository is the product itself — the very image [i18n-keyless.com](https://i18n-keyless.com)
runs: the translation API, the dashboard, and the MCP server, in one Docker container.

- **Hosted**: [i18n-keyless.com](https://i18n-keyless.com) — a subscription per project, nothing to run.
- **Self-hosted**: this image on your own server. Fully free, unlimited projects.
  Fully free, unlimited projects. [Donations](https://i18n-keyless.com/self-hosted) are optional and support development.

The client SDKs (React, Vue, Angular, Node, browser, Rails, and more) live in
[arnaudambro/i18n-keyless](https://github.com/arnaudambro/i18n-keyless) (MIT).
Documentation: <https://docs.i18n-keyless.com>.

**Common objections — and the facts:**

- **Lock-in?** Self-host the same image, export all translations as JSON, or commit a static bundle. Every SDK is MIT.
- **Machine translation?** AI is the default. Edit any cell by hand; the AI never overwrites a human edit.
- **No plurals?** `count`, `ordinal` and `select` produce every CLDR form each language needs, validated by `Intl.PluralRules`.
- **One maintainer?** The server source is public, every SDK is MIT, the wire protocol is documented. Your data leaves in one JSON export.

## Run it

With [ONCE](https://once.com):

```bash
curl -fsSL https://get.once.com | sh
once   # add an app: ghcr.io/ambroselli-io/i18n-keyless:latest, then a host name
```

With docker compose:

```bash
mkdir i18n-keyless && cd i18n-keyless
curl -fsSL https://i18n-keyless.com/self-hosted/docker-compose.yml -o docker-compose.yml
docker compose up -d
open http://localhost:1800
```

Then create the admin account and paste your AI provider key on the Settings screen. The
instance boots unconfigured on purpose: everything is entered from the dashboard, or set
in the environment (`self-hosted/.env.example`). Full guide:
<https://docs.i18n-keyless.com/docs/guides/self-hosting>.

## Layout

| Directory | What it is |
| --- | --- |
| `api-express/` | The API: Express + TypeScript, Prisma on SQLite or Postgres, translation through the Vercel AI SDK (Mistral, OpenAI, Anthropic, Google, or any OpenAI-compatible endpoint), the MCP server with OAuth 2.1. Port 1800 in development. |
| `dashboard/` | The dashboard: Vite + React SPA, served by the API from the same origin. Port 1802 in development. |
| `self-hosted/` | The Dockerfile (context = repository root), `docker-compose.yml`, `entrypoint.sh`. |

Each directory is an independent npm package: `cd` into it before running scripts.

## Develop

```bash
cd api-express && cp .env.example .env   # DATABASE_URL=file:./dev.db is enough
npm ci && npm run dev                    # generates both Prisma clients, applies the schema, starts on :1800
cd ../dashboard && npm ci && npm run dev # :1802, proxies the API
```

Tests: `npm test` in each directory (`api-express` runs its suite against a temporary
database; see `src/__tests__/helpers/`). Typecheck: `npm run typecheck`.

Build the image from source: `docker build -f self-hosted/Dockerfile -t i18n-keyless .`

## How it works

- **The source text is the key.** `Translations` has one row per source sentence and one
  column per language (48 of them). A miss calls the AI provider once, with the project's
  context, and the result is cached for every client after.
- **Two keys per project.** A public bearer token for the SDKs and a private key for
  administration. The dashboard signs in with email and password; agents use OAuth 2.1
  on `POST /mcp`.
- **Roles, not switches.** The first account on an empty instance is the admin. Admins
  create projects and promote users; owners manage members. The same image runs
  i18n-keyless.com and every self-hosted instance — there is no billing code in it.
- **The licence is checked offline.** An Ed25519 signature against the public key in
  `api-express/src/service/license.ts`. The server never calls home.

## What it does not do

- **48 target languages**, no others: one `t_<lang>` column each.
- **The first request of a never-seen string is an AI call**, about 500 ms for a short UI
  string; every later request is a cache hit, and concurrent misses are coalesced into one call.
- **Plurals, ordinals and gender go through `count` / `ordinal` / `select`**: the model writes
  one ICU message per language, validated against `Intl.PluralRules`. There is no hand-authored
  ICU and no date / number formatting; that is the client's `Intl`.
- **No translation memory, glossary, in-context editor, screenshot context or translator
  workflow, and no custom prompt.** Meaning goes in `context` per string; corrections are made by
  hand in the dashboard and are never overwritten by the AI; a per-cell mark records a human review.
- **Translations live in the database, not in git.** The dashboard exports a project to JSON.
- **UI strings only**: not documents, not pages rendered at build time.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). This repository is a published mirror of the
maintainer's development repository: pull requests are welcome and are applied there, then
mirrored back.

## Licence

[Elastic License 2.0](LICENSE). Use it, read it, change it, ship it with your product. Two
limits: do not offer it to others as a hosted service, and do not remove the licence-key
check that unlocks more than one project.
