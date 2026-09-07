export interface CustomError extends Error {
  status?: 400 | 401 | 402 | 403 | 404 | 500;
  /**
   * The message is written for the caller, not for a log: `sendError` sends it verbatim
   * instead of the generic apology. Only ever set on errors we throw on purpose.
   */
  expose?: boolean;
  /** Machine-readable error code for agent consumption. */
  errorCode?: string;
}
