/**
 * The OpenAPI 3.1 document served at /docs.
 *
 * Built from the same constants the code uses (order types, limits, error codes,
 * idempotency key pattern, body limit, configured precision and default price), so the
 * docs cannot drift from the implementation. tests/contract/openapi-contract.test.ts
 * checks real responses against it and fails if any documented response is never produced.
 */
import type { AppConfig } from '../../config/app.config';
import { buildPaths } from './paths';
import { buildSchemas } from './schemas';

/**
 * OpenAPI 3.1 contract, served at /docs (UI) and /docs/openapi.json (raw).
 * The parts are in this folder: paths.ts (endpoints), schemas.ts (shapes), shared.ts.
 */
export const buildOpenApiDocument = (config: AppConfig): Record<string, unknown> => ({
  openapi: '3.1.0',
  info: {
    title: 'Ionixx Order Splitter API',
    version: '1.0.0',
    description:
      'Splits a total BUY/SELL amount across a model portfolio, returns the amount and ' +
      'fractional share quantity per stock, when the order should execute, and order history. ' +
      `Current settings: default price USD ${config.order.defaultStockPrice}, ` +
      `quantity precision ${config.order.quantityPrecision} decimal places, market ` +
      `${config.market.timeZone} ${config.market.openTime}-${config.market.closeTime} Mon-Fri, ` +
      `${config.market.holidays.length} configured holiday(s). ` +
      'Data is held in memory and lost on restart. ' +
      (!config.auth.disabled
        ? 'Authentication: send your partner API key in the X-API-Key header.'
        : 'Authentication is DISABLED on this instance (development mode).'),
  },
  // Relative, so the document is correct wherever the service is deployed.
  servers: [{ url: '/' }],
  tags: [{ name: 'Orders' }, { name: 'Health' }],
  paths: buildPaths(config),
  components: {
    securitySchemes: {
      ApiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
    },
    schemas: buildSchemas(config),
  },
});
