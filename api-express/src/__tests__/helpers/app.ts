import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import configurePassport from '~/middlewares/passport';
import { sendError } from '~/middlewares/errors';

/**
 * Mounts a router with the same wrapping `src/index.ts` gives it, so tests exercise the
 * real middleware stack without importing index.ts — which calls app.listen() at module
 * load and exports nothing.
 *
 * `passport: true` mirrors index.ts:108 (`passport(app)`), which registers the 'user'
 * JWT strategy the dashboard routes authenticate against.
 */
export function makeApp(mountPath: string, router: express.Router, options: { passport?: boolean } = {}) {
  const app = express();
  app.use(cookieParser());
  if (options.passport) configurePassport(app);
  app.use(mountPath, cors(), express.json({ limit: '5mb' }), router);
  app.use(sendError);
  return app;
}
