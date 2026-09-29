import express from 'express';
import prisma from '~/prisma';
import { catchErrors } from '../middlewares/errors.ts';

const router = express.Router();

router.post(
  '/ping',
  catchErrors(async (req: express.Request, res: express.Response) => {
    const { install_id, version } = req.body ?? {};
    if (!install_id || typeof install_id !== 'string') {
      res.status(400).json({ ok: false, error: 'install_id required' });
      return;
    }

    await prisma.selfHostedPing.create({
      data: {
        install_id: install_id.slice(0, 64),
        version: typeof version === 'string' ? version.slice(0, 32) : 'unknown',
      },
    });

    res.status(200).json({ ok: true });
  }),
);

export default router;
