import express, { Router } from 'express';
import type { OrderController } from '../controllers/order.controller';
import { idempotency } from '../middlewares/idempotency.middleware';
import { methodNotAllowed } from '../middlewares/method-not-allowed.middleware';
import { requireJson } from '../middlewares/require-json.middleware';
import type { AuditLog } from '../lib/audit';
import type { Logger } from '../lib/logger';
import type { IdempotencyStore } from '../repositories/idempotency.store';
import { JSON_BODY_LIMIT } from '../lib/http-limits';

/**
 * Order endpoints, mounted at /api/v1/orders:
 *
 *   POST /           create a split order        -> 201 + Location
 *   GET  /           the partner's order history -> 200 (limit, offset, orderType)
 *   GET  /:orderId   one order                   -> 200, or 404 (also for another partner's order)
 *
 * Any other method on these paths gets 405 + Allow. Validation happens in the controller.
 */
export const createOrderRouter = (
  controller: OrderController,
  idempotencyStore: IdempotencyStore,
  audit: AuditLog,
  logger: Logger,
): Router => {
  const router = Router();

  // Mounted after apiRateLimit -> apiKeyAuth -> partnerRateLimit (app.ts): the body is
  // only read once the caller is authenticated and within its limits.
  router.post(
    '/',
    requireJson(),
    express.json({ limit: JSON_BODY_LIMIT }),
    idempotency(idempotencyStore, audit, logger),
    controller.create,
  );
  router.get('/', controller.list);
  router.get('/:orderId', controller.getById);
  router.all('/', methodNotAllowed(['GET', 'POST']));
  router.all('/:orderId', methodNotAllowed(['GET']));

  return router;
};
