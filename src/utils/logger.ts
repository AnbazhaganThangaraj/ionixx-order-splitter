/** Logging: the app's structured pino logger, and the audit log for security events. */
import pino, { type DestinationStream, type Logger } from 'pino';
import type { AppConfig } from '../config/app.config';

export type { Logger };

/**
 * Structured JSON logger. Request bodies are never logged (they describe a
 * user's investments); credentials are redacted defensively.
 */
export const createLogger = (
  level: AppConfig['logLevel'],
  destination?: DestinationStream,
): Logger =>
  pino(
    {
      level,
      base: { service: 'ionixx-order-splitter' },
      timestamp: pino.stdTimeFunctions.isoTime,
      // Defence in depth: nothing logs headers or secrets today, but if someone adds
      // e.g. logger.info({ req }) later, credentials are still masked.
      redact: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-api-key"]',
        'headers["x-api-key"]',
        'apiKey',
        '*.apiKey',
      ],
    },
    destination,
  );

/**
 * Security- and business-relevant events, logged separately from access logs so
 * they can be shipped to a SIEM, retained longer and alerted on
 * (e.g. a spike of auth.failed from one IP).
 */
export type AuditEvent =
  | 'auth.failed'
  | 'rate_limit.exceeded'
  | 'order.created'
  | 'idempotency.replayed'
  | 'idempotency.conflict';

export interface AuditLog {
  record(event: AuditEvent, details: Record<string, unknown>): void;
}

/** Audit events are pino log lines tagged { audit: true, event }. Never include secrets or order contents. */
export const createAuditLog = (logger: Logger): AuditLog => {
  const audit = logger.child({ audit: true });
  return {
    record: (event, details) => {
      audit.info({ event, ...details }, `audit: ${event}`);
    },
  };
};
