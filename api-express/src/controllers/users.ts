import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { catchErrors } from '~/middlewares/errors';
import prisma from '~/prisma';

const router: express.Router = express.Router();

const rootLimiter = rateLimit({
  windowMs: 1 * 1000, // 1 seconds
  limit: 2, // Limit each IP to 2 requests per `window`.
  // identifier: (req: RequestWithTranslationApiKey) => req.apiKeyInfos.key || req.ip,
  message: 'Too many requests, please try again later.',
  statusCode: 429,
});

router.get(
  '/count',
  rootLimiter,
  catchErrors(async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const count = await prisma.translationsApiKeys.count();
    console.log('count', count);
    res.status(200).send({ ok: true, data: { count } });
  }),
);

export default router;
