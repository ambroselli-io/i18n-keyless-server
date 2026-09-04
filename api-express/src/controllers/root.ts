import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { catchErrors } from '~/middlewares/errors';

const router: express.Router = express.Router();

const rootLimiter = rateLimit({
  windowMs: 1 * 1000, // 1 seconds
  limit: 2, // Limit each IP to 2 requests per `window` (here, per 15 minutes).
  // identifier: (req: RequestWithTranslationApiKey) => req.apiKeyInfos.key || req.ip,
  message: 'Too many requests, please try again later.',
  statusCode: 429,
});

router.get(
  '/',
  rootLimiter,
  catchErrors(async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'unsafe-inline' 'self'; style-src 'unsafe-inline' 'self';",
    );
    res.status(200).send({ ok: true });
  }),
);

export default router;
