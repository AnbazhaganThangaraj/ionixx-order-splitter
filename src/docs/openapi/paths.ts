/** OpenAPI paths: every endpoint with its parameters, request examples and responses. */
import type { AppConfig } from '../../config/app.config';
import { IDEMPOTENCY_KEY_PATTERN } from '../../middlewares/idempotency.middleware';
import { ORDER_TYPES } from '../../types/order.enums';
import { JSON_BODY_LIMIT } from '../../utils/http';
import { ORDER_LIMITS } from '../../validators/order.validator';
import { errorResponse, secured, securedErrorResponses } from './shared';

export const buildPaths = (config: AppConfig): Record<string, unknown> => ({
  '/api/v1/orders': {
    post: {
      tags: ['Orders'],
      summary: 'Calculate and create a split order',
      security: secured,
      parameters: [
        {
          name: 'Idempotency-Key',
          in: 'header',
          required: false,
          description:
            'Optional. Retrying with the same key and body replays the original response ' +
            'instead of creating a second order. Scoped per partner, kept for ' +
            `${config.idempotency.ttlSeconds} seconds.`,
          schema: { type: 'string', pattern: IDEMPOTENCY_KEY_PATTERN },
        },
      ],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/CreateOrderRequest' },
            examples: {
              briefExample: {
                summary: 'USD 100 into AAPL 60% / TSLA 40% at the default price',
                value: {
                  orderType: 'BUY',
                  totalAmount: '100',
                  currency: 'USD',
                  portfolio: [
                    { symbol: 'AAPL', allocation: '60' },
                    { symbol: 'TSLA', allocation: '40' },
                  ],
                },
              },
              partnerPrices: {
                summary: 'Partner-supplied market price for AAPL',
                value: {
                  orderType: 'SELL',
                  totalAmount: '250.00',
                  portfolio: [
                    { symbol: 'AAPL', allocation: '60', marketPrice: '187.43' },
                    { symbol: 'TSLA', allocation: '40' },
                  ],
                },
              },
            },
          },
        },
      },
      responses: {
        ...securedErrorResponses,
        '201': {
          description: 'Order created',
          headers: {
            Location: { schema: { type: 'string' }, description: 'URL of the new order' },
            'X-Request-Id': { schema: { type: 'string' } },
            'Idempotent-Replayed': {
              schema: { type: 'string', enum: ['true'] },
              description: 'Present when this is a replay of an earlier response',
            },
          },
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } },
        },
        '400': errorResponse('Invalid JSON or failed validation', 'VALIDATION_ERROR'),
        '409': errorResponse(
          'A request with this Idempotency-Key is still being processed',
          'IDEMPOTENCY_REQUEST_IN_PROGRESS',
        ),
        '413': errorResponse(`Body larger than ${JSON_BODY_LIMIT}`, 'PAYLOAD_TOO_LARGE'),
        '415': errorResponse('Content-Type is not application/json', 'UNSUPPORTED_MEDIA_TYPE'),
        '422': errorResponse(
          'The order would not trade anything (ORDER_NOT_EXECUTABLE: every line rounds ' +
            'down to zero shares), or the Idempotency-Key was reused with a different body ' +
            '(IDEMPOTENCY_KEY_REUSED)',
          'ORDER_NOT_EXECUTABLE',
        ),
        '503': errorResponse(
          'The in-memory order store is full (MAX_STORED_ORDERS); no new orders until restart',
          'STORAGE_FULL',
        ),
      },
    },
    get: {
      tags: ['Orders'],
      summary: "List the partner's historic orders (newest first)",
      security: secured,
      parameters: [
        {
          name: 'limit',
          in: 'query',
          schema: {
            type: 'integer',
            minimum: 1,
            maximum: ORDER_LIMITS.maxPageSize,
            default: ORDER_LIMITS.defaultPageSize,
          },
        },
        { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
        { name: 'orderType', in: 'query', schema: { type: 'string', enum: [...ORDER_TYPES] } },
      ],
      responses: {
        ...securedErrorResponses,
        '200': {
          description: 'A page of orders',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/OrderPage' } } },
        },
        '400': errorResponse('Invalid query parameters', 'VALIDATION_ERROR'),
      },
    },
  },
  '/api/v1/orders/{orderId}': {
    get: {
      tags: ['Orders'],
      summary: 'Get one of your orders',
      security: secured,
      parameters: [
        {
          name: 'orderId',
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        },
      ],
      responses: {
        ...securedErrorResponses,
        '200': {
          description: 'The order',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } },
        },
        '400': errorResponse('orderId is not a UUID', 'VALIDATION_ERROR'),
        '404': errorResponse('No order with this id for your partner account', 'NOT_FOUND'),
      },
    },
  },
  '/health/live': {
    get: {
      tags: ['Health'],
      summary: 'Liveness probe (also available as /health)',
      responses: {
        '200': {
          description: 'Process is up',
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/HealthLive' } },
          },
        },
      },
    },
  },
  '/health/ready': {
    get: {
      tags: ['Health'],
      summary: 'Readiness probe',
      responses: {
        '200': {
          description: 'Ready to receive traffic',
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/HealthReady' } },
          },
        },
        '503': {
          description: 'Shutting down; stop sending traffic',
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/HealthReady' } },
          },
        },
      },
    },
  },
});
