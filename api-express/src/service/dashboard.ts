import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import compression from 'compression';
import express from 'express';
import { DASHBOARD_DIST } from '~/config';

/**
 * This process serves the dashboard itself, from the same origin as the API: one port,
 * one URL to put behind a reverse proxy (or behind ONCE), no CORS between the two.
 *
 * `dashboard/` builds a static SPA: `index.html`, hashed assets, and whatever sits in its
 * public/. Mounted LAST in `index.ts`: every API route has had its chance, so `/`,
 * `/login`, `/dashboard`, `/key/:key`… fall through to `index.html` and the router in the
 * browser takes over. A missing build (development, where Vite serves the dashboard on
 * its own port) leaves the API alone.
 */
export async function mountDashboard(app: express.Express) {
  const dist = resolve(process.cwd(), DASHBOARD_DIST);
  const index = resolve(dist, 'index.html');
  if (!existsSync(index)) {
    console.log(`Dashboard build not found at ${index}: serving the API only (dev runs it on Vite).`);
    return;
  }

  app.use(compression());
  // Hashed build assets never change content for a given name → cache them forever.
  app.use('/assets', express.static(resolve(dist, 'assets'), { immutable: true, maxAge: '1y' }));
  app.use(express.static(dist, { index: false, redirect: false }));

  // The SPA fallback, for navigations only: an API path that reached here is a 404 as
  // JSON, not a page.
  app.get(/.*/, (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!req.accepts('html') || req.path.startsWith('/assets/')) {
      next();
      return;
    }
    res.sendFile(index);
  });
}
