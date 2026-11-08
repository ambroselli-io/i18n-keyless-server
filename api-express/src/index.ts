import 'dotenv/config';
import '~/prisma';

import * as Sentry from '@sentry/node';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import logger from 'morgan';
import passport from './middlewares/passport';

import { APP_URL, ENVIRONMENT, PORT, SENTRY_KEY, VERSION } from './config.ts';
import { catchErrors, notFound, sendError } from './middlewares/errors.ts';
import { rootMarkdown } from './middlewares/markdown-root.ts';
import { capture } from './third-parties/sentry.ts';
import { announceSettings, appUrl } from './service/instance-settings.ts';
import { bootPing } from './service/telemetry.ts';
import { mountDashboard } from './service/dashboard.ts';

import translateRouter from './controllers/translate.ts';
import instanceRouter from './controllers/instance.ts';
import usersRouter from './controllers/users.ts';
import userRouter from './controllers/user.ts';
import projectRouter from './controllers/project.ts';
import oauthRouter, { oauthProtocolRouter } from './controllers/oauth.ts';
import mcpRouter, { loadDocs } from './controllers/mcp.ts';
import openapiRouter from './controllers/openapi.ts';
import selfHostedRouter from './controllers/self-hosted.ts';

import packageJson from '../package.json';
import { getAllTranslations } from '../scripts/get-all-translations.ts';
// The licence, the AI key and the public URL: from the environment or from the dashboard's
// settings screen. An instance boots without them — ONCE installs the image before anyone
// can configure it — and says in the log what is still missing.
announceSettings();

// Put together a schema
const app = express();

app.use(
  logger('tiny', {
    // skip: function (req, res) {
    //   return req.method === 'OPTIONS';
    // },
  }),
);

app.set('trust proxy', 1 /* number of proxies between user and server: only CLoudflare */);
const sentryEnabled = ENVIRONMENT !== 'development' && ENVIRONMENT !== 'test' && SENTRY_KEY;

if (sentryEnabled) {
  Sentry.init({
    dsn: SENTRY_KEY,
    // One project for every instance, told apart by the origin they run on.
    environment: `api-express-${ENVIRONMENT}-${(APP_URL ?? 'unknown').replace(/^https?:\/\//, '')}`,
    release: VERSION,
    integrations: [
      // enable HTTP calls tracing
      new Sentry.Integrations.Http({ tracing: true }),
      // enable Express.js middleware tracing
      new Sentry.Integrations.Express({ app }),
      // Automatically instrument Node.js libraries and frameworks
      ...Sentry.autoDiscoverNodePerformanceMonitoringIntegrations(),
    ],

    // 1% was too low to debug a customer complaint. 10% by default, tunable per deploy.
    tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? 0.1),
  });
}

app.use(Sentry.Handlers.requestHandler());
app.use(Sentry.Handlers.tracingHandler());

// hello world
const now = new Date();
app.get('/health', async (req, res) => {
  res.send(`Hello World at ${now.toISOString()} version ${packageJson.version}`);
});
// The healthcheck ONCE (once.com) polls; same answer, their path.
app.get('/up', (_req, res) => {
  res.status(200).send('OK');
});

app.get('/config.js', async (req, res) => {
  res.send({ VERSION });
});

// Machine-readable API surface for agents.
app.use('/openapi.json', cors(), openapiRouter);

// Content negotiation on the root: the docs for an agent, the dashboard for a human.
// The rule, and the trap it guards against, live in the middleware — with its tests.
app.get('/', rootMarkdown(loadDocs));

// Serve llms.txt directly from the API too, fetched from the docs site.
app.get(
  '/llms.txt',
  cors(),
  catchErrors(async (_req: express.Request, res: express.Response) => {
    const docs = await loadDocs();
    res.set('Content-Type', 'text/markdown; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=3600');
    res.send(docs.text);
  }),
);

app.use((_req, res, next) => {
  res.header('API-Version', '3');
  res.header(
    'Access-Control-Expose-Headers',
    'API-Version, RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset, Retry-After',
  );
  next();
});

// Pre middleware
app.use(express.urlencoded({ extended: true }));
// This process also serves the dashboard, a Vite SPA with inline scripts: helmet's default
// CSP would block it. Every other helmet default stays.
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(cookieParser());

app.use((req, res, next) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  next();
});
// sentry context/user
app.use(async (req, res, next) => {
  const { version, appbuild, appdevice, currentroute, unique_id } = req.headers || {};
  if (version) Sentry.setTag('version', version as string);
  if (appbuild) Sentry.setTag('appbuild', appbuild as string);
  if (appdevice) Sentry.setTag('appdevice', appdevice as string);
  if (currentroute) Sentry.setTag('currentroute', currentroute as string);
  if (unique_id) Sentry.setTag('unique_id', unique_id as string);
  next();
});

app.post('/sentry-check', async (req, res) => {
  capture('sentry-check', { extra: { test: 'test' } });
  res.status(200).send({ ok: true, data: 'Sentry checked!' });
});

// check version before checking other controllers
passport(app);
// getAllTranslations();

// One origin serves the API and the dashboard, so the cookie routes need CORS only for the
// dashboard's Vite dev server (which proxies the API anyway) and for the operator's own
// public URL — a setting, hence read per request. SDK routes take open CORS below.
const corsOptions: cors.CorsOptions = {
  credentials: true,
  origin: (origin, callback) => {
    const allowed = [appUrl(), 'http://localhost:1802', 'http://localhost:1803'];
    callback(null, !!origin && allowed.includes(origin));
  },
};

// Routes
app.use('/robots.txt', (req, res) => {
  res.type('text/plain');
  // A dashboard is somebody's tool, not a page to index. The marketing site is elsewhere.
  res.send(`User-agent: *\nDisallow: /`);
});

// The MCP server and its OAuth 2.1 authorization server (see MCP_PLAN.md). Any agent, from
// any origin, must reach these; the consent calls ride the dashboard cookie instead.
const openCors = cors({ origin: '*', exposedHeaders: ['WWW-Authenticate', 'Mcp-Session-Id'] });
app.use(['/authorize', '/token', '/register', '/revoke', '/.well-known'], openCors);
app.use(oauthProtocolRouter);
app.use('/oauth', cors(corsOptions), express.json({ limit: '5mb' }), oauthRouter);
// The SDK traffic and the agents. No licence gate: the product installs free and
// translates free. What a licence unlocks is the second project — the check lives on
// creation, in `service/project-creation.ts`.
app.use('/mcp', openCors, express.json({ limit: '5mb' }), mcpRouter);

app.use('/self-hosted', cors(), express.json({ limit: '1kb' }), selfHostedRouter);
app.use('/translate', cors(), express.json({ limit: '5mb' }), translateRouter);
app.use('/instance', cors(corsOptions), express.json({ limit: '1mb' }), instanceRouter);
app.use('/user', cors(corsOptions), express.json({ limit: '5mb' }), userRouter);
app.use('/project', cors(corsOptions), express.json({ limit: '5mb' }), projectRouter);
app.use('/users', cors(corsOptions), express.json({ limit: '5mb' }), usersRouter);

async function start() {
  // `/` and every other unmatched path is the dashboard, served from this same origin.
  // Absent in development when the dashboard runs on its own Vite server.
  await mountDashboard(app);
  app.use(notFound);
  app.use(Sentry.Handlers.errorHandler());
  app.use(sendError);

  // Start the server
  app.listen(Number(PORT), process.env.HOST || "0.0.0.0", () => {
    console.log(`RUN ON PORT ${PORT}`);
    bootPing();
  });
}

start().catch((error) => {
  console.error(error);
  process.exit(1);
});
