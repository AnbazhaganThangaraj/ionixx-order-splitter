/**
 * HTTP helpers shared by middleware and controllers: the JSON body limit, per-request
 * values on res.locals, and response capture (used by idempotency).
 */
import type { Response } from 'express';

/** Maximum accepted JSON request body. Shared by the body parser and the API docs. */
export const JSON_BODY_LIMIT = '100kb';

/**
 * Per-request values that middleware stores on res.locals: the request id (set by
 * requestId), the partner id (set by apiKeyAuth) and the router mount path (set by
 * recordMountPath). Kept here so controllers and middleware share them without
 * depending on each other.
 */
type Locals = Record<string, unknown>;

/** Request id set by the requestId middleware ('unknown' if absent). */
export const getRequestId = (locals: Locals): string =>
  typeof locals.requestId === 'string' ? locals.requestId : 'unknown';

/** Authenticated partner id; throws if the route is not behind apiKeyAuth. Use in order handlers. */
export const getPartnerId = (locals: Locals): string => {
  if (typeof locals.partnerId !== 'string') {
    // Programming error: route mounted without apiKeyAuth.
    throw new Error('partnerId missing: apiKeyAuth middleware not applied');
  }
  return locals.partnerId;
};

/** Partner id if authenticated yet, else undefined. Use where auth may not have run (logs, errors). */
export const findPartnerId = (locals: Locals): string | undefined =>
  typeof locals.partnerId === 'string' ? locals.partnerId : undefined;

export interface CapturedResponse {
  readonly statusCode: number;
  readonly body: unknown;
  readonly location: string | undefined;
  /** True when the response was fully sent with a 2xx status. */
  readonly succeeded: boolean;
}

/**
 * Calls `onSettled` exactly once when the response finishes or the connection closes,
 * with the status, the JSON body passed to res.json() and the Location header.
 */
export const onResponseSettled = (
  res: Response,
  onSettled: (response: CapturedResponse) => void,
): void => {
  let body: unknown;
  const originalJson = res.json.bind(res);
  res.json = (value: unknown) => {
    body = value;
    return originalJson(value);
  };

  let settled = false;
  const settle = (): void => {
    if (settled) return;
    settled = true;
    const location = res.getHeader('Location');
    onSettled({
      statusCode: res.statusCode,
      body,
      location: typeof location === 'string' ? location : undefined,
      succeeded: res.writableFinished && res.statusCode >= 200 && res.statusCode < 300,
    });
  };
  res.on('finish', settle);
  res.on('close', settle);
};
