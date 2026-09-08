import type express from 'express';
import { catchErrors } from './errors.ts';

/**
 * Content negotiation on `/`, where the dashboard SPA and the agent-readable docs both want
 * to answer.
 *
 * The trap: `req.accepts('text/markdown')` is TRUE in every browser. A browser ends its
 * Accept header with the wildcard type `star/star;q=0.8`, and a wildcard matches whatever
 * you ask about. Asking "does this client accept markdown?" therefore answers yes for every
 * human, and the root of the instance stops being the dashboard.
 *
 * So ask which of the two the client PREFERS. `accepts([...])` returns the best match, and
 * an unweighted wildcard resolves to the first type offered — `text/html`. Only a client
 * that names markdown above HTML (an agent, `curl -H 'Accept: text/markdown'`) gets the docs.
 */
export function prefersMarkdown(req: express.Request): boolean {
  return req.accepts(['text/html', 'text/markdown']) === 'text/markdown';
}

type LoadDocs = () => Promise<{ text: string }>;

/**
 * The `/` handler. Answers the docs in place: a redirect to another host would be cached by
 * the browser — a `301` on a root URL outlives any fix — and the dashboard is what a human
 * asked for. Everything else calls `next()` and falls through to the SPA.
 */
export function rootMarkdown(loadDocs: LoadDocs) {
  return catchErrors(async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!prefersMarkdown(req)) return next();
    const docs = await loadDocs();
    res.set('Content-Type', 'text/markdown; charset=utf-8');
    res.set('Vary', 'Accept');
    res.set('Cache-Control', 'public, max-age=3600');
    res.send(docs.text);
  });
}
