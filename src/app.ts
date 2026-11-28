/**
 * Builds the Express application. Start here to see how the codebase fits together:
 *
 *   HTTP layer      routes/ -> middlewares/ -> controllers/ -> validators/
 *   business logic  services/ + domain/   (depends only on interfaces; no Express imports)
 *   infrastructure  repositories/ + lib/  (in-memory storage, clock, logger, ...)
 *
 * createApp is the composition root: the ONLY place where concrete classes are chosen
 * and passed in. To swap an implementation (e.g. a database-backed OrderRepository or a
 * holiday-aware MarketScheduler) change it here, or pass it via AppDependencies in tests.
 * Architecture diagrams: docs/ARCHITECTURE.md.
 */
import { randomUUID } from 'node:crypto';
import express, { type Express } from 'express';
import type { AppConfig } from './config/app.config';
import { OrderController } from './controllers/order.controller';
import { createAuditLog } from './lib/audit';
import { type Clock, systemClock } from './lib/clock';
import { AppLifecycle } from './lib/lifecycle';
import { createLogger, type Logger } from './lib/logger';
import { apiKeyAuth } from './middlewares/api-key-auth.middleware';
import { connectionDrain } from './middlewares/connection-drain.middleware';
import { errorHandler } from './middlewares/error.middleware';
import { notFound } from './middlewares/not-found.middleware';
import { apiRateLimit, partnerRateLimit } from './middlewares/rate-limit.middleware';
import { requestId } from './middlewares/request-id.middleware';
import {
  apiSecurityHeaders,
  docsSecurityHeaders,
  noStore,
} from './middlewares/security.middleware';
import { recordMountPath, responseTimeLogger } from './middlewares/response-time.middleware';
import { type IdempotencyStore, InMemoryIdempotencyStore } from './repositories/idempotency.store';
import { InMemoryOrderRepository } from './repositories/in-memory-order.repository';
import type { OrderRepository } from './repositories/order.repository';
import { createDocsRouter } from './routes/docs.routes';
import { createHealthRouter } from './routes/health.routes';
import { createOrderRouter } from './routes/order.routes';
import { WeekdayMarketScheduler, type MarketScheduler } from './services/market-scheduler.service';
import { OrderCalculator } from './services/order-calculator.service';
import { OrderService } from './services/order.service';

/** Replaceable collaborators, mainly so tests can fix the clock or inject failures. */
export interface AppDependencies {
  readonly logger?: Logger;
  readonly lifecycle?: AppLifecycle;
  readonly clock?: Clock;
  readonly repository?: OrderRepository;
  readonly idempotencyStore?: IdempotencyStore;
  readonly scheduler?: MarketScheduler;
  readonly generateId?: () => string;
}

/**
 * Composition root: wires config and dependencies together and builds the
 * Express app without starting a listener, so tests can drive it in-process.
 */
export const createApp = (config: AppConfig, deps: AppDependencies = {}): Express => {
  const logger = deps.logger ?? createLogger(config.logLevel);
  const audit = createAuditLog(logger);
  const clock = deps.clock ?? systemClock;
  const lifecycle = deps.lifecycle ?? new AppLifecycle();
  const idempotencyStore =
    deps.idempotencyStore ??
    new InMemoryIdempotencyStore(clock, config.idempotency.ttlSeconds * 1000);

  const orderService = new OrderService({
    repository: deps.repository ?? new InMemoryOrderRepository(),
    calculator: new OrderCalculator(config.order),
    scheduler: deps.scheduler ?? new WeekdayMarketScheduler(config.market),
    clock,
    generateId: deps.generateId ?? randomUUID,
    audit,
  });

  const app = express();
  app.disable('x-powered-by');
  // Behind N proxies, req.ip must be the client's address (used by rate limiting and logs),
  // taken from X-Forwarded-For. 0 means "no proxy": the header is ignored and cannot be spoofed.
  app.set('trust proxy', config.http.trustProxyHops === 0 ? false : config.http.trustProxyHops);

  // Global middleware, in this order for every request:
  app.use(apiSecurityHeaders()); // helmet: CSP, HSTS, nosniff, ...
  app.use(connectionDrain(lifecycle)); // during shutdown: ask clients to reconnect elsewhere
  app.use(requestId()); // X-Request-Id: ties a response to its log line
  app.use(responseTimeLogger(logger)); // one log line per request with durationMs
  // No global body parser: request bodies are parsed only on routes that accept them,
  // AFTER rate limiting and authentication (see order.routes.ts), so anonymous or
  // throttled clients cannot make the server buffer and parse bodies.

  // Public routes: probes and API docs need no API key.
  app.use('/health', recordMountPath(), createHealthRouter(lifecycle, clock));
  app.use('/docs', recordMountPath(), docsSecurityHeaders(), createDocsRouter(config));
  // Order API: per-IP limit BEFORE auth (cheap rejection of floods), per-partner quota
  // AFTER auth (needs the partner id). Order matters; see docs/PRODUCTION.md.
  app.use(
    '/api/v1/orders',
    recordMountPath(),
    noStore(),
    apiRateLimit(config.http.rateLimit, audit),
    apiKeyAuth(config.auth, audit),
    partnerRateLimit(config.http.rateLimit, audit),
    createOrderRouter(new OrderController(orderService), idempotencyStore, audit, logger),
  );

  // Must stay last: unknown paths -> 404, then every error -> one JSON error format.
  app.use(notFound());
  app.use(errorHandler(logger));

  return app;
};
