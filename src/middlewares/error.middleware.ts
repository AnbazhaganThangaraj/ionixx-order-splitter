/**
 * Everything that turns a request into an error response, mounted at the end of the chain:
 *
 *   notFound          unknown path                      -> 404 NOT_FOUND
 *   methodNotAllowed  known path, unsupported method    -> 405 + Allow header
 *   errorHandler      any error thrown or passed on     -> one JSON shape:
 *                     { error: { code, message, details }, requestId }
 */
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { AppError, NotFoundError, truncate } from '../errors/app-error';
import { toAppError } from '../errors/domain-error.mapper';
import { fromHttpClientError, isHttpClientError } from '../errors/http-client-error';
import { DomainError } from '../errors/order.errors';
import { getRequestId } from '../utils/http';
import type { Logger } from '../utils/logger';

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

/** Full path for the error message, e.g. /api/v1/orders/123. */
const routePath = (baseUrl: string, path: string): string =>
  `${baseUrl}${path === '/' ? '' : path}` || '/';

/**
 * Mounted with router.all() after a path's real handlers: a known path called with an
 * unsupported method gets 405 + Allow (RFC 9110) instead of a misleading 404.
 * OPTIONS is answered with 204 + Allow (no CORS: this API is server-to-server).
 */
export const methodNotAllowed = (allowed: readonly string[]): RequestHandler => {
  const methods = allowed.includes('GET') ? [...allowed, 'HEAD'] : [...allowed];
  const allowHeader = [...methods, 'OPTIONS'].join(', ');

  return (req, res, next) => {
    res.setHeader('Allow', allowHeader);
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next(
      new AppError(
        405,
        'METHOD_NOT_ALLOWED',
        `Method ${req.method} is not allowed on ${routePath(req.baseUrl, req.path)}; allowed: ${allowHeader}`,
      ),
    );
  };
};

/**
 * Single place that turns errors into HTTP responses:
 * { error: { code, message, details }, requestId }.
 *
 * - AppError                 -> its own status, code and message
 * - DomainError              -> mapped by domain-error.mapper (e.g. 404, 422)
 * - http-errors client error -> mapped to a 4xx with a specific code (never a 500)
 * - anything else            -> logged with its stack; client gets a generic 500
 */
export const errorHandler =
  (logger: Logger): ErrorRequestHandler =>
  (error: unknown, _req, res, next) => {
    if (res.headersSent) {
      // Too late to send an error body: log it, then let Express close the connection.
      logger.error(
        { err: error, requestId: getRequestId(res.locals) },
        'Error after response started',
      );
      next(error);
      return;
    }

    const requestId = getRequestId(res.locals);
    let appError: AppError;

    const fromDomain = error instanceof DomainError ? toAppError(error) : undefined;

    if (error instanceof AppError) {
      appError = error;
    } else if (fromDomain !== undefined) {
      appError = fromDomain;
    } else if (isHttpClientError(error)) {
      appError = fromHttpClientError(error);
    } else {
      logger.error({ err: error, requestId }, 'Unhandled error');
      appError = new AppError(
        500,
        'INTERNAL_ERROR',
        'An unexpected error occurred. Please retry later; if it keeps happening, contact support with the requestId.',
      );
    }

    res.status(appError.statusCode).json({
      error: { code: appError.code, message: appError.message, details: appError.details },
      requestId,
    });
  };
