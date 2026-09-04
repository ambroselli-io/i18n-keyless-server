/**
 * The database this run owns. Set by `vitest.config.ts` to a name unique per invocation,
 * so concurrent runs cannot truncate each other's fixtures. Override with
 * `TEST_POSTGRES_URL` to point at a database you manage yourself (it will not be dropped).
 */
export const TEST_DATABASE_URL =
  process.env.TEST_POSTGRES_URL ?? 'postgresql://postgres@localhost/i18nkeyless_test';
