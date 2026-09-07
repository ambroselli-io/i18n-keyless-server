import crypto from 'node:crypto';
import dayjs from 'dayjs';

// dev: "localhost:PORT"
// prod: "https://your-domain.com,/\.your-domain\.com$/"
const CORS_ORIGINS = process.env.CORS_ORIGINS?.split(',') ?? [];
// JWT-signing & encryption secret. Docker: entrypoint.sh persists one on the volume.
// Outside Docker: set SECRET in the environment; the random fallback is ephemeral.
const SECRET = process.env.SECRET || crypto.randomBytes(32).toString('hex');

const APP_NAME = 'i18n-keyless';
const COOKIE_NAME = 'i18nkeyless_express_jwt';

/**
 * The public URL of this instance. One origin serves the API and the dashboard, so the two
 * are the same thing; `API_URL` stays as an alias for the OAuth issuer and old configs.
 */
const APP_URL = process.env.APP_URL ?? process.env.API_URL;
const API_URL = process.env.API_URL ?? APP_URL;

/** Postgres (`postgresql://…`) or SQLite (`file:…`): `src/prisma.ts` picks the client. */
const DATABASE_URL = process.env.DATABASE_URL ?? process.env.POSTGRES_URL;

/**
 * The model that translates (`src/utils/ai-model.ts`). `MISTRAL_API_KEY` is the historical
 * name and still works as the key of the default provider.
 */
const AI_PROVIDER = process.env.AI_PROVIDER ?? 'mistral';
const AI_MODEL = process.env.AI_MODEL ?? '';
const AI_API_KEY = process.env.AI_API_KEY ?? process.env.MISTRAL_API_KEY;
const AI_BASE_URL = process.env.AI_BASE_URL;
const MISTRAL_API_KEY = AI_API_KEY;

const PORT = process.env.PORT ?? 3000;
const ENVIRONMENT = process.env.ENVIRONMENT ?? process.env.NODE_ENV ?? 'development';

/**
 * Error reports go to the maintainer by default, on every instance: that is how the
 * product gets fixed. `SENTRY_KEY=off` turns them off; any other value is the operator's
 * own DSN. The dashboard's DSN travels to the browser through `GET /instance`.
 */
const MAINTAINER_SENTRY_API_DSN =
  'https://6d24dde640aa9cf413627e3266533d8d@o117731.ingest.us.sentry.io/4511091608387584';
const MAINTAINER_SENTRY_DASHBOARD_DSN =
  'https://ecf1f1ed655aa6da0981a1848fac53b4@o117731.ingest.us.sentry.io/4508840322203648';
const SENTRY_OFF = process.env.SENTRY_KEY === 'off';
const SENTRY_KEY = SENTRY_OFF ? '' : process.env.SENTRY_KEY || MAINTAINER_SENTRY_API_DSN;
const DASHBOARD_SENTRY_KEY = SENTRY_OFF
  ? ''
  : process.env.DASHBOARD_SENTRY_KEY || MAINTAINER_SENTRY_DASHBOARD_DSN;

const buildId = JSON.stringify(`${dayjs().format('DD-MM-YYYY')} vers ${dayjs().format('HH')}:00`);
const VERSION = buildId;

/**
 * The lifetime licence of this instance (`src/service/license.ts`). Every instance has
 * one, the vendor's included: the product is one image, and the licence is what was bought.
 */
const LICENSE_KEY = process.env.LICENSE_KEY;
/** Where the built dashboard lives; served by this process on the same origin. */
const DASHBOARD_DIST = process.env.DASHBOARD_DIST ?? '../dashboard/dist';

export {
  PORT,
  API_URL,
  APP_URL,
  DATABASE_URL,
  ENVIRONMENT,
  SENTRY_KEY,
  DASHBOARD_SENTRY_KEY,
  VERSION,
  CORS_ORIGINS,
  MISTRAL_API_KEY,
  AI_PROVIDER,
  AI_MODEL,
  AI_API_KEY,
  AI_BASE_URL,
  SECRET,
  APP_NAME,
  COOKIE_NAME,
  LICENSE_KEY,
  DASHBOARD_DIST,
};
