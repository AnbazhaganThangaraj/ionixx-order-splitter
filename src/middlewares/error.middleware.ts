/**
 * Everything that turns a request into an error response, mounted at the end of the chain:
 *
 *   notFound          unknown path                      -> 404 NOT_FOUND
 *   methodNotAllowed  known path, unsupported method    -> 405 + Allow header
 *   errorHandler      any error thrown or passed on     -> one JSON shape:
 *                     { error: { code, message, details }, requestId }
 */
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { AppError, NotFoundError, quote, truncate } from '../errors/app-error';
import { getRequestId } from '../utils/http';
import { DomainError } from '../errors/order.errors';
import { toAppError } from '../errors/domain-error.mapper';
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
 * Errors created with the `http-errors` convention (used by express.json / body-parser):
 * `expose: true` means the message is safe to show and the status is a client error.
 */
interface HttpClientError {
  readonly status: number;
  readonly expose: true;
  readonly message: string;
  readonly type?: string;
  readonly limit?: number;
  readonly charset?: string;
  readonly encoding?: string;
}

const isHttpClientError = (error: unknown): error is HttpClientError =>
  typeof error === 'object' &&
  error !== null &&
  'expose' in error &&
  error.expose === true &&
  'status' in error &&
  typeof error.status === 'number' &&
  error.status >= 400 &&
  error.status < 500;

const formatBytes = (bytes: number): string =>
  bytes >= 1024 ? `${Math.round(bytes / 1024)}kb` : `${bytes} bytes`;

/** Turns request-reading failures (JSON parsing, size, charset, compression) into API errors. */
const fromHttpClientError = (error: HttpClientError): AppError => {
  switch (error.type) {
    case 'entity.parse.failed':
      return new AppError(
        400,
        'INVALID_JSON',
        'Request body is not valid JSON; send a JSON object',
        [
          // The parser's message points at the problem, e.g. "... at position 20".
          { path: 'body', message: error.message.slice(0, 200) },
        ],
      );
    case 'entity.too.large':
      return new AppError(
        413,
        'PAYLOAD_TOO_LARGE',
        `Request body is too large (limit ${formatBytes(error.limit ?? 0)})`,
      );
    case 'charset.unsupported':
      return new AppError(
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        `Unsupported charset ${quote((error.charset ?? 'unknown').toUpperCase())}; send JSON encoded as UTF-8`,
      );
    case 'encoding.unsupported':
      return new AppError(
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        `Unsupported Content-Encoding ${quote(error.encoding ?? 'unknown')}; use gzip, deflate, br or none`,
      );
    default:
      // e.g. a gzip/br body that fails to decompress, or a body shorter than Content-Length.
      return new AppError(
        error.status,
        'BAD_REQUEST',
        `Request body could not be read: ${error.message.slice(0, 200)}`,
      );
  }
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
