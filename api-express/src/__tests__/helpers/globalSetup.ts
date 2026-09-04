import { execSync } from 'node:child_process';
import { TEST_DATABASE_URL } from './env';

const PSQL_PATH = `/Applications/Postgres.app/Contents/Versions/latest/bin:${process.env.PATH}`;

function psql(url: string, sql: string) {
  return execSync(`psql "${url}" -v ON_ERROR_STOP=1 -At -c ${JSON.stringify(sql)}`, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PATH: PSQL_PATH },
  })
    .toString()
    .trim();
}

const dbName = TEST_DATABASE_URL.split('/').pop()!;
const adminUrl = TEST_DATABASE_URL.replace(/\/[^/]+$/, '/postgres');
/** A database named after this run is ours to drop; a caller-supplied one is not. */
const isDisposable = !process.env.TEST_POSTGRES_URL_EXTERNAL && /_test_\d+$/.test(dbName);

/**
 * Creates this run's database and brings it to the current migration state. Runs once per
 * `vitest` invocation, before any test file.
 */
export function setup() {
  if (!psql(adminUrl, `SELECT 1 FROM pg_database WHERE datname = '${dbName}'`)) {
    psql(adminUrl, `CREATE DATABASE "${dbName}"`);
  }

  execSync('npx prisma migrate deploy', {
    stdio: 'inherit',
    env: { ...process.env, POSTGRES_URL: TEST_DATABASE_URL, NODE_ENV: 'test' },
  });
}

/** Drops the per-run database so repeated runs do not litter the server. */
export function teardown() {
  if (!isDisposable) return;
  try {
    psql(adminUrl, `DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  } catch {
    // a leftover database is not worth failing a green run over
  }
}
