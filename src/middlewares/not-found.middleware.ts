import type { RequestHandler } from 'express';
import { NotFoundError, truncate } from '../errors/app-error';

/**
 * Catch-all for paths no router matched. Mounted after every router and before the
 * error handler, so an unknown path gets the standard JSON error body (404 NOT_FOUND)
 * instead of Express's default HTML page.
 */
export const notFound = (): RequestHandler => (req, _res, next) => {
  next(
    new NotFoundError(
      `Route ${req.method} ${truncate(req.path)} does not exist; see /docs for the available endpoints`,
    ),
  );
};
