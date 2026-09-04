# i18n-keyless, self-hosted

The same product as [i18n-keyless.com](https://i18n-keyless.com) — the translation API,
the dashboard, the MCP server — in one Docker container, on your own machine. It is the
very image i18n-keyless.com runs. Free to install, and one project is free forever; a €30
lifetime licence unlocks unlimited projects.
Full guide: <https://docs.i18n-keyless.com/docs/guides/self-hosting>.

## With ONCE

```bash
curl -fsSL https://get.once.com | sh
once   # add an app: ghcr.io/ambroselli-io/i18n-keyless:latest, then a host name
```

Open the host name: create the admin account, then paste your AI key on the Settings
screen — no licence needed to start. ONCE does the domain, TLS, updates and backups.

## With docker compose

```bash
mkdir i18n-keyless && cd i18n-keyless
curl -fsSL https://i18n-keyless.com/self-hosted/docker-compose.yml -o docker-compose.yml
docker compose up -d
open http://localhost:1800   # same: admin account, then Settings
```

An `.env` next to the compose file (`curl -fsSL https://i18n-keyless.com/self-hosted/env.example -o .env`)
can set any of it instead; a value from the environment wins and is read-only in the dashboard.

## Conventions (ONCE-compatible)

| | |
| --- | --- |
| HTTP | port 80 |
| Healthcheck | `GET /up` — answers before any configuration |
| Data | `/storage` — `i18n-keyless.db` (SQLite), `settings.json` (AI key, URL, licence), `secret` |
| Database | SQLite by default; `DATABASE_URL=postgresql://…` for Postgres |
| Licence | Optional: one project runs without it. On the Settings screen, or `LICENSE_KEY`; checked offline |

## Build from source

From the repository root: `docker build -f self-hosted/Dockerfile -t i18n-keyless .`
