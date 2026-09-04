# Contributing

Thank you for looking under the hood.

## Bugs and ideas

Open an issue with the version (`GET /instance` shows it), the database (SQLite or
Postgres), and what you expected. For a security problem, do not open an issue: email
arnaud@ambroselli.io.

## Pull requests

1. Keep the change small and explain the why in the description.
2. Run the suites of the packages you touched: `npm run typecheck && npm test` in
   `api-express/` and `dashboard/`. `api-express` also runs `npm run format` (Prettier) on
   commit.
3. Never add a list column (`String[]`) to `prisma/schema.prisma`: SQLite has none.
4. Behaviour shared by the HTTP routes and the MCP tools belongs in `api-express/src/service/`,
   not in a route, or the agent and the dashboard drift apart.
5. Do not add billing, email sending, or a "mode" switch to the product. The image must stay
   byte-identical between i18n-keyless.com and a self-hosted instance.

This repository mirrors the maintainer's development repository. A merged pull request is
applied there and published back here with the next release, so your commit may appear
under a mirror commit that credits you in the message.

By contributing you agree that your contribution is licensed under the
[Elastic License 2.0](LICENSE) like the rest of the code.
