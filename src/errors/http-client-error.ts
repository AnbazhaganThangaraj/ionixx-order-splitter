/**
 * Maps request-reading failures from Express's body parser (bad JSON, body too large,
 * unsupported charset or encoding, corrupt compressed body) to specific API errors,
 * so a client mistake is always a 4xx with a clear message and never a 500.
 * Used by errorHandler (middlewares/error.middleware.ts).
 */
import { AppError, quote } from './app-error';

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

export const isHttpClientError = (error: unknown): error is HttpClientError =>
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
export const fromHttpClientError = (error: HttpClientError): AppError => {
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
