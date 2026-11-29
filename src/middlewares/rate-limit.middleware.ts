import type { Request, RequestHandler, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { AppConfig } from '../config/app.config';
import { AppError } from '../errors/app-error';
import type { ErrorCode } from '../errors/error-codes';
import type { AuditLog } from '../utils/logger';
import { findPartnerId, getPartnerId, getRequestId } from '../utils/http';

export type RateLimitOptions = AppConfig['http']['rateLimit'];

/** express-rate-limit attaches its counters to the request as `req.rateLimit`. */
const retryAfterSeconds = (req: unknown, windowMs: number): number => {
  const info = (req as { rateLimit?: { resetTime?: Date } }).rateLimit;
  const resetAt = info?.resetTime?.getTime();
  const ms = resetAt === undefined ? windowMs : resetAt - Date.now();
  return Math.max(1, Math.ceil(ms / 1000));
};

const windowText = (windowMs: number): string =>
  windowMs % 60_000 === 0 ? `${windowMs / 60_000} min` : `${Math.round(windowMs / 1000)} s`;

interface LimiterSpec {
  /** Policy name in the RateLimit headers and the audit event's `scope`. */
  readonly scope: 'ip' | 'partner';
  readonly limit: number;
  readonly windowMs: number;
  readonly errorCode: ErrorCode;
  /** Start of the error message, e.g. "Partner request quota exceeded". */
  readonly describe: string;
  /** Counter key; express-rate-limit's IP key (IPv6-safe) when omitted. */
  readonly keyGenerator?: (req: Request, res: Response) => string;
  /** Count only responses with this status (e.g. 401); every request counts when omitted. */
  readonly countOnlyStatus?: number;
}

/**
 * One fixed-window limiter: IETF RateLimit / RateLimit-Policy headers, Retry-After, an
 * audit event and the usual error body. Counters are in memory, i.e. per process; use a
 * shared store (e.g. Redis) or the API gateway when running several instances.
 */
const createRateLimiter = (spec: LimiterSpec, audit: AuditLog): RequestHandler =>
  rateLimit({
    windowMs: spec.windowMs,
    limit: spec.limit,
    identifier: spec.scope,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    ...(spec.keyGenerator === undefined ? {} : { keyGenerator: spec.keyGenerator }),
    ...(spec.countOnlyStatus === undefined
      ? {}
      : {
          // Every request is counted on arrival, then un-counted once the response turns
          // out not to have the given status.
          skipSuccessfulRequests: true,
          requestWasSuccessful: (_req: Request, res: Response) =>
            res.statusCode !== spec.countOnlyStatus,
        }),
    handler: (req, res, next) => {
      const partnerId = findPartnerId(res.locals);
      audit.record('rate_limit.exceeded', {
        requestId: getRequestId(res.locals),
        scope: spec.scope,
        clientIp: req.ip,
        ...(partnerId === undefined ? {} : { partnerId }),
      });
      next(
        new AppError(
          429,
          spec.errorCode,
          `${spec.describe} (limit ${spec.limit} per ${windowText(spec.windowMs)}); ` +
            `retry in ${retryAfterSeconds(req, spec.windowMs)} s`,
        ),
      );
    },
  });

/**
 * Per client IP, BEFORE authentication, counting only FAILED authentication (401):
 * slows down API-key guessing and anonymous floods (junk bodies are rejected with 401
 * before being parsed). Authenticated traffic is governed by the partner quota alone, so
 * a partner calling from one server IP, or many partners behind one proxy, can use their
 * full quota.
 */
export const apiRateLimit = (
  { windowMs, max }: RateLimitOptions,
  audit: AuditLog,
): RequestHandler =>
  createRateLimiter(
    {
      scope: 'ip',
      limit: max,
      windowMs,
      errorCode: 'RATE_LIMITED',
      describe: 'Too many failed authentication attempts from this IP address',
      countOnlyStatus: 401,
    },
    audit,
  );

/**
 * Per partner, AFTER authentication: a fair-use quota per partner, independent of how
 * many IPs the partner uses or how many partners share an IP.
 */
export const partnerRateLimit = (
  { windowMs, partnerMax }: RateLimitOptions,
  audit: AuditLog,
): RequestHandler =>
  createRateLimiter(
    {
      scope: 'partner',
      limit: partnerMax,
      windowMs,
      errorCode: 'PARTNER_QUOTA_EXCEEDED',
      describe: 'Partner request quota exceeded',
      keyGenerator: (_req, res) => getPartnerId(res.locals),
    },
    audit,
  );
