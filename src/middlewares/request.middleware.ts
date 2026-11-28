/**
 * Middleware that runs on every request, plus the JSON body helper for POST routes:
 *
 *   requestId           give each request an id (X-Request-Id) to match responses to logs
 *   recordMountPath     remember the router's mount path for the log line
 *   responseTimeLogger  one log line per request with durationMs (the brief's response time)
 *   connectionDrain     during shutdown, ask clients to reconnect elsewhere
 *   jsonBody            415 unless Content-Type is JSON, then parse with a size limit
 */
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import express, { type Request, type RequestHandler } from 'express';
import { AppError, quote, truncate } from '../errors/app-error';
import { findPartnerId, getRequestId, JSON_BODY_LIMIT } from '../utils/http';
import type { Logger } from '../utils/logger';
import type { AppLifecycle } from '../utils/process';

export const REQUEST_ID_HEADER = 'x-request-id';

/** Accept a caller's correlation id only if it is short and harmless to log. */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Gives every request an id (reusing the partner's X-Request-Id when safe) and
 * echoes it back, so a partner's support ticket can be matched to our logs.
 */
export const requestId = (): RequestHandler => (req, res, next) => {
  const incoming = req.get(REQUEST_ID_HEADER);
  const id = incoming !== undefined && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
  res.locals.requestId = id;
  res.setHeader(REQUEST_ID_HEADER, id);
  next();
};

/**
 * Express resets req.baseUrl when a request leaves a router (e.g. an error is
 * passed on to the error handler), so remember the mount path while it is known.
 */
export const recordMountPath = (): RequestHandler => (req, res, next) => {
  res.locals.mountPath = req.baseUrl;
  next();
};

/** Route template (e.g. /api/v1/orders/:orderId) groups requests for metrics; falls back to the path. */
const routeOf = (req: Request, locals: Record<string, unknown>): string => {
  const route: unknown = req.route;
  if (
    route !== null &&
    typeof route === 'object' &&
    'path' in route &&
    typeof route.path === 'string'
  ) {
    const mountPath = typeof locals.mountPath === 'string' ? locals.mountPath : req.baseUrl;
    const routePath = route.path === '/' ? '' : route.path;
    return `${mountPath}${routePath}` || '/';
  }
  // No named route (unmatched paths, static Swagger UI files): log the full original
  // path, without the query string, truncated so log labels cannot grow without limit.
  // (req.path is relative to the current router, e.g. "/" inside /docs.)
  return truncate(req.originalUrl.split('?')[0] ?? req.path, 100);
};

/**
 * Instruments every response time in milliseconds using a monotonic clock
 * (performance.now is not affected by system clock changes) and logs one
 * structured line per request. Bodies and query values are not logged.
 */
export const responseTimeLogger =
  (logger: Logger): RequestHandler =>
  (req, res, next) => {
    const start = performance.now();

    let logged = false;
    const log = (): void => {
      if (logged) return;
      logged = true;
      const durationMs = Math.round((performance.now() - start) * 100) / 100;
      // A connection closed before the response finished is logged as 499 (client closed).
      const aborted = !res.writableFinished;
      const statusCode = aborted ? 499 : res.statusCode;
      const entry = {
        requestId: getRequestId(res.locals),
        method: req.method,
        route: routeOf(req, res.locals),
        statusCode,
        durationMs,
        clientIp: req.ip,
        partnerId: findPartnerId(res.locals),
        ...(aborted ? { aborted: true } : {}),
      };
      const message = `${req.method} ${entry.route} ${statusCode} ${durationMs}ms${aborted ? ' (client closed)' : ''}`;

      if (statusCode >= 500) logger.error(entry, message);
      else if (statusCode >= 400) logger.warn(entry, message);
      else logger.info(entry, message);
    };
    res.on('finish', log);
    res.on('close', log);

    next();
  };

/** While shutting down, ask clients not to reuse the connection for further requests. */
export const connectionDrain =
  (lifecycle: AppLifecycle): RequestHandler =>
  (_req, res, next) => {
    if (lifecycle.isDraining) res.setHeader('Connection', 'close');
    next();
  };

/** Rejects bodies that are not declared as JSON instead of treating them as empty. */
const requireJson = (): RequestHandler => (req, _res, next) => {
  if (!req.is('application/json')) {
    const received = req.get('content-type');
    next(
      new AppError(
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        `Content-Type must be application/json (${
          received === undefined ? 'no Content-Type header was sent' : `got ${quote(received)}`
        })`,
      ),
    );
    return;
  }
  next();
};

/**
 * For routes that accept a body. Use it after authentication and rate limiting (see
 * order.routes.ts), so anonymous or throttled clients never make the server parse a body.
 */
export const jsonBody = (): RequestHandler[] => [
  requireJson(),
  express.json({ limit: JSON_BODY_LIMIT }),
];
