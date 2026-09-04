import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

/**
 * Each `vitest` invocation owns its own database.
 *
 * The suite truncates every table between tests, so two concurrent runs against one
 * database silently delete each other's fixtures and report failures that have nothing to
 * do with the code — which is exactly what happened when a mutation-testing run overlapped
 * a normal one. This config file is evaluated once, in the main process, before any worker
 * spawns, so the name computed here is shared by globalSetup and every worker.
 */
const TEST_DATABASE_URL =
  process.env.TEST_POSTGRES_URL ?? `postgresql://postgres@localhost/i18nkeyless_test_${process.pid}`;

// globalSetup runs in this same process and reads it from here.
process.env.TEST_POSTGRES_URL = TEST_DATABASE_URL;

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    environment: 'node',
    globals: true,
    globalSetup: ['./src/__tests__/helpers/globalSetup.ts'],
    setupFiles: ['./src/__tests__/helpers/setup.ts'],
    // Set here rather than in setup.ts: static imports hoist above any top-level
    // assignment, so PrismaClient would be constructed before the url was overridden.
    // `test.env` wins over any `.env` Vitest loads, which is the point: the suite must not
    // read the developer's own configuration. `API_URL` in particular is fed to `new URL()`
    // by the Stripe checkout route, so an absent one is a 500 rather than a clear failure —
    // the tests passed on every machine that had a `.env` and failed in CI, which has none.
    env: {
      POSTGRES_URL: TEST_DATABASE_URL,
      NODE_ENV: 'test',
      MISTRAL_API_KEY: 'test-mistral-key',
      API_URL: 'https://api.test.i18n-keyless.com',
      APP_URL: 'https://app.test.i18n-keyless.com',
      STRIPE_SECRET_KEY: 'sk_test_key',
      STRIPE_WEBHOOK_SECRET: 'whsec_test',
      STRIPE_USAGE_PRICE_ID: 'price_test_usage',
      STRIPE_FIXED_PRICE_ID: 'price_test_fixed',
      // Where `settings.json` goes (service/instance-settings.ts): never the developer's
      // own `.data/`, and never `/storage`.
      DATA_DIR: join(tmpdir(), `i18nkeyless-test-${process.pid}`),
    },
    // The suite shares one database per run and truncates between tests, so files must not
    // run concurrently within a run.
    fileParallelism: false,
    hookTimeout: 60_000,
    testTimeout: 30_000,
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/controllers/**', 'src/middlewares/**', 'src/utils/**'],
      exclude: ['src/__tests__/**'],
    },
  },
});
