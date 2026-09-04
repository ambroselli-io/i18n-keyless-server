import type express from 'express';
import type { Dialect } from '~/utils/langs';

const minimumVersion = '1.1.2';

/**
 * Which spelling of the language codes this client understands, from the `Version` header
 * every SDK has always sent (it is the client package's own version, e.g. `2.6.2`).
 *
 * major >= 3 -> the v3 codes. Anything else, unparseable or absent -> v2. Absent must mean
 * v2: an old client that predates the header is by definition not a v3 one, and answering
 * it in v3 codes would silently drop Chinese and Czech from its dictionary.
 */
export function wireDialect(req: express.Request): Dialect {
  const major = Number.parseInt(String(req.headers.version ?? ''), 10);
  return Number.isFinite(major) && major >= 3 ? 'v3' : 'v2';
}

export default function versionCheck(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction,
) {
  const {
    version,
    // appbuild,
    appdevice,
    // currentroute,
    // authorization,
  } = req.headers;

  // if (!version) {
  //   res.status(403).send({
  //     ok: false,
  //     error: 'Version is required',
  //   });
  //   return;
  // }

  // if (version < minimumVersion) {
  //   res.status(403).send({
  //     ok: false,
  //     error: `i18n-keyless v${version} is superseded by v${minimumVersion}. Please update your application.`,
  //   });
  //   return;
  // }
  // console.log('versionCheck', version);
  next();
}
