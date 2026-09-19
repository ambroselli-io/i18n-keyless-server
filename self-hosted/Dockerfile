# syntax=docker/dockerfile:1
# i18n-keyless: the API and the dashboard, in one container, on SQLite (or Postgres, by
# DATABASE_URL). The very image i18n-keyless.com runs. Built from the repository root:
#
#   docker build -f self-hosted/Dockerfile -t i18n-keyless .
#
# ONCE-compatible (https://github.com/basecamp/once): HTTP on port 80, healthcheck at /up,
# persistent data in /storage — and it boots with no configuration at all, because ONCE
# installs an image before anyone can configure it: the licence and the AI key are entered
# on the dashboard's Settings screen once the container is up.

FROM node:24-bookworm-slim AS base
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# ---------------------------------------------------------------------------
# The API and both Prisma clients (Postgres and SQLite). Full install: the API runs on tsx
# and applies its schema with the prisma CLI at boot, both devDependencies.
# ---------------------------------------------------------------------------
FROM base AS api
COPY api-express/package.json api-express/package-lock.json ./api-express/
RUN cd api-express && npm ci
COPY api-express ./api-express
RUN cd api-express && npm run prisma-generate

# ---------------------------------------------------------------------------
# The dashboard, a static SPA. It imports the API's types through ../api-express, hence
# the previous stage.
# ---------------------------------------------------------------------------
FROM api AS dashboard
COPY dashboard/package.json dashboard/package-lock.json ./dashboard/
RUN cd dashboard && npm ci
COPY dashboard ./dashboard
RUN cd dashboard && npm run build

# ---------------------------------------------------------------------------
# Runtime.
# ---------------------------------------------------------------------------
FROM base AS runtime
ENV NODE_ENV=production \
  PORT=80 \
  DATA_DIR=/storage \
  DATABASE_URL=file:/storage/i18n-keyless.db \
  DASHBOARD_DIST=../dashboard/dist
COPY --from=api /app/api-express ./api-express
COPY --from=dashboard /app/dashboard/dist ./dashboard/dist
RUN IMAGE_VERSION=$(node -e "process.stdout.write(require('./api-express/package.json').version)") \
  && echo "IMAGE_VERSION=$IMAGE_VERSION" >> /etc/environment \
  && echo "$IMAGE_VERSION" > /app/.image-version
COPY self-hosted/ping.mjs /app/self-hosted/ping.mjs
COPY self-hosted/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh && mkdir -p /storage
VOLUME ["/storage"]
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/up').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
WORKDIR /app/api-express
ENTRYPOINT ["/entrypoint.sh"]
