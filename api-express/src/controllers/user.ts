import express from 'express';
import passport from 'passport';
import { catchErrors } from '../middlewares/errors';
import type { RequestWithUser } from '~/types/request';
const router: express.Router = express.Router();
import prisma from '~/prisma';
import jwt from 'jsonwebtoken';
import { comparePassword, hashPassword } from '~/service/crypto';
import type { UserConnexionResponse } from '~/types/responses';
import { cookieOptions, JWT_MAX_AGE, logoutCookieOptions } from '~/utils/cookie';
import { COOKIE_NAME, SECRET } from '~/config';
import { learnAppUrl } from '~/service/instance-settings';
// import { refreshMaterializedViews } from '~/utils/refreshMaterializedViews';

router.post(
  '/connexion',
  catchErrors(
    async (
      req: express.Request,
      res: express.Response<UserConnexionResponse>,
      next: express.NextFunction,
    ) => {
      const email = (req.body.email as string).trim();
      const passwordUser = (req.body.passwordUser as string).trim();
      const newUserToken = (req.body?.newUserToken as string)?.trim();

      if (!email) {
        res.status(400).send({
          ok: false,
          data: { user: null },
          message: '',
          error: 'Veuillez renseigner votre email',
        });
        return;
      }
      if (!passwordUser) {
        res.status(400).send({
          ok: false,
          data: { user: null },
          message: '',
          error: 'Veuillez renseigner votre mot de passe',
        });
        return;
      }

      let user = await prisma.user.findUnique({ where: { email } });
      if (!user) {
        res.status(400).send({
          ok: false,
          data: { user: null },
          message: '',
          error: "L'email est incorrect, ou vous n'avez pas encore de compte",
        });
        return;
      }
      const existingPassword = await prisma.password.findFirst({
        where: { email },
      });
      if (!existingPassword) {
        if (!newUserToken || newUserToken !== user.new_user_token) {
          res.status(400).send({
            ok: false,
            data: { user: null },
            message: '',
            error: 'Invalid token',
          });
          return;
        }
        const newPassword = await hashPassword(passwordUser);
        await prisma.password.create({
          data: {
            email,
            password: newPassword,
          },
        });
      } else {
        if (!existingPassword.password?.trim()) {
          const newPassword = await hashPassword(passwordUser);
          await prisma.password.update({
            where: { email },
            data: {
              email,
              password: newPassword,
            },
          });
        } else {
          const isOk = await comparePassword(passwordUser, existingPassword.password);
          if (!isOk) {
            res.status(400).send({
              ok: false,
              data: { user: null },
              message: '',
              error: 'Wrong email or password',
            });
            return;
          }
        }
      }
      const token = jwt.sign({ email }, SECRET, {
        expiresIn: JWT_MAX_AGE,
      });
      res.cookie(COOKIE_NAME, token, cookieOptions());
      res.status(200).send({ ok: true, data: { user }, message: '', error: '' });
    },
  ),
);

/**
 * The first account of an empty instance, and only that one: it is the admin. Afterwards
 * people arrive by invitation (`/login?token=…`) or are promoted by an admin.
 */
router.post(
  '/setup',
  catchErrors(async (req: express.Request, res: express.Response<UserConnexionResponse>) => {
    const email = (req.body.email as string | undefined)?.trim() ?? '';
    const password = (req.body.password as string | undefined)?.trim() ?? '';
    if (!email || !email.includes('@') || !password) {
      res
        .status(400)
        .send({ ok: false, data: { user: null }, message: '', error: 'Missing email or password' });
      return;
    }
    if ((await prisma.user.count()) > 0) {
      res.status(400).send({
        ok: false,
        data: { user: null },
        message: '',
        error: 'This instance already has an account. Sign in, or ask an admin for an invitation.',
      });
      return;
    }
    const user = await prisma.user.create({ data: { email, is_admin: true } });
    await prisma.password.create({ data: { email, password: await hashPassword(password) } });
    // The URL the admin signed up on is the instance's public URL, unless one was configured.
    // Before the cookie: `secure` depends on it.
    learnAppUrl(req);
    const token = jwt.sign({ email }, SECRET, { expiresIn: JWT_MAX_AGE });
    res.cookie(COOKIE_NAME, token, cookieOptions());
    res.status(200).send({ ok: true, data: { user }, message: '', error: '' });
  }),
);

/** Promote or demote a user. Admins only; an admin cannot demote themselves. */
router.put(
  '/admin',
  passport.authenticate('user', { session: false, failWithError: true }),
  catchErrors(async (req: RequestWithUser, res: express.Response) => {
    if (!req.user?.is_admin) {
      res.status(403).send({ ok: false, error: 'Admins only', data: {}, message: '' });
      return;
    }
    const email = (req.body.email as string | undefined)?.trim() ?? '';
    const is_admin = req.body.is_admin;
    if (!email || typeof is_admin !== 'boolean') {
      res.status(400).send({ ok: false, error: 'Missing email or is_admin', data: {}, message: '' });
      return;
    }
    if (email === req.user.email && !is_admin) {
      res.status(400).send({ ok: false, error: 'You cannot demote yourself', data: {}, message: '' });
      return;
    }
    const target = await prisma.user.findUnique({ where: { email } });
    if (!target) {
      res.status(404).send({ ok: false, error: 'User not found', data: {}, message: '' });
      return;
    }
    const user = await prisma.user.update({ where: { email }, data: { is_admin } });
    res.status(200).send({ ok: true, data: { user }, error: '', message: '' });
  }),
);

router.post(
  '/logout',
  passport.authenticate('user', { session: false, failWithError: true }),
  catchErrors(async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    res.clearCookie(COOKIE_NAME, logoutCookieOptions());
    res.status(200).send({ ok: true });
  }),
);

router.get(
  '/me',
  passport.authenticate('user', { session: false, failWithError: true }),
  catchErrors(async (req: RequestWithUser, res: express.Response, next: express.NextFunction) => {
    res.status(200).send({ ok: true, data: { user: req.user }, error: null });
  }),
);

export default router;
