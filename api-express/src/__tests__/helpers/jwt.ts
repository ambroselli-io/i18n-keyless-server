import jwt from 'jsonwebtoken';
import { COOKIE_NAME, SECRET } from '~/config';

/**
 * The dashboard sends the project api key in `Authorization: Bearer …` (for
 * withBearerToken) and the user JWT in a cookie — one header cannot carry both, and
 * passport's extractor falls back to `req.cookies[COOKIE_NAME]`.
 */
export const jwtCookie = (email: string) => `${COOKIE_NAME}=${jwt.sign({ email }, SECRET)}`;
