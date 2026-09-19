#!/bin/sh
# Boot of the container. Runs from /app/api-express. Data lives in /storage (ONCE's
# convention); DATA_DIR overrides it. The licence, the AI key and the public URL are NOT
# needed here: the instance boots without them, answers /up, and an admin enters them on
# the dashboard's Settings screen (kept in $DATA_DIR/settings.json). Set them in the
# environment to lock them instead.
set -eu

DATA_DIR="${DATA_DIR:-/storage}"
mkdir -p "$DATA_DIR"
export DATA_DIR

# The JWT secret of the dashboard sessions. SECRET wins; ONCE hands one over as
# SECRET_KEY_BASE; otherwise one is generated once per install and kept on the volume, so
# a restart or an upgrade never signs everyone out.
if [ -z "${SECRET:-}" ]; then
  if [ -n "${SECRET_KEY_BASE:-}" ]; then
    SECRET="$SECRET_KEY_BASE"
  else
    if [ ! -f "$DATA_DIR/secret" ]; then
      node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))" > "$DATA_DIR/secret"
    fi
    SECRET="$(cat "$DATA_DIR/secret")"
  fi
  export SECRET
fi

# Bring the database to the current schema. SQLite: `db push` is the whole migration story
# (one tenant, one file); it refuses a destructive change rather than applying it.
# Postgres: the migration history, like the vendor's own deploy. The Postgres schema names
# its datasource POSTGRES_URL (the historical name; the API accepts either), so the CLI
# needs it too.
case "${DATABASE_URL:-}" in
  file:*) npx prisma db push --schema prisma/sqlite/schema.prisma --skip-generate ;;
  *)
    : "${POSTGRES_URL:=$DATABASE_URL}"
    export POSTGRES_URL
    npx prisma migrate deploy
    ;;
esac

# Anonymous telemetry: tell the SaaS that this instance booted. A stable install ID is
# generated once and kept on the volume. Set TELEMETRY=off to disable.
if [ "${TELEMETRY:-on}" != "off" ]; then
  if [ ! -f "$DATA_DIR/.install-id" ]; then
    node -e "process.stdout.write(require('node:crypto').randomUUID())" > "$DATA_DIR/.install-id"
  fi
  INSTALL_ID="$(cat "$DATA_DIR/.install-id")"
  IMAGE_VERSION="${IMAGE_VERSION:-$(cat /app/.image-version 2>/dev/null || echo unknown)}"
  node /app/self-hosted/ping.mjs "$INSTALL_ID" "$IMAGE_VERSION" &
fi

exec npx tsx ./src/index.ts
