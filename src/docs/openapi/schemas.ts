/** OpenAPI schemas: the shapes of requests, orders, pages and errors. */
import type { AppConfig } from '../../config/app.config';
import { ERROR_CODES } from '../../errors/error-codes';
import {
  EXECUTION_REASONS,
  ORDER_STATUSES,
  ORDER_TYPES,
  PRICE_SOURCES,
  SUPPORTED_CURRENCIES,
} from '../../types/order.enums';
import { ORDER_LIMITS } from '../../validators/order.validator';
import { DECIMAL, decimalString, MONEY } from './shared';

export const buildSchemas = (config: AppConfig): Record<string, unknown> => ({
  CreateOrderRequest: {
    type: 'object',
    additionalProperties: false,
    required: ['orderType', 'totalAmount', 'portfolio'],
    properties: {
      orderType: { type: 'string', enum: [...ORDER_TYPES] },
      totalAmount: decimalString('Amount to buy or sell, > 0, max 2 decimal places.', '100.00'),
      currency: { type: 'string', enum: [...SUPPORTED_CURRENCIES], default: 'USD' },
      portfolio: {
        type: 'array',
        minItems: 1,
        maxItems: ORDER_LIMITS.maxPortfolioSize,
        description: 'Allocations must add up to exactly 100. Symbols must be unique.',
        items: { $ref: '#/components/schemas/PortfolioItem' },
      },
    },
  },
  PortfolioItem: {
    type: 'object',
    additionalProperties: false,
    required: ['symbol', 'allocation'],
    properties: {
      symbol: {
        type: 'string',
        example: 'AAPL',
        description: 'Ticker; normalised to upper case.',
      },
      allocation: decimalString(
        'Percentage of the order, > 0 and <= 100, max 4 decimal places.',
        '60',
      ),
      marketPrice: decimalString(
        `Optional partner price, > 0. Overrides the default USD ${config.order.defaultStockPrice}.`,
        '187.43',
      ),
    },
  },
  OrderLine: {
    type: 'object',
    additionalProperties: false,
    required: [
      'symbol',
      'allocationPercent',
      'allocatedAmount',
      'price',
      'priceSource',
      'quantity',
      'estimatedValue',
      'residualAmount',
    ],
    properties: {
      symbol: { type: 'string', example: 'AAPL' },
      allocationPercent: { type: 'string', pattern: DECIMAL, example: '60' },
      allocatedAmount: { type: 'string', pattern: MONEY, example: '60.00' },
      price: { type: 'string', pattern: DECIMAL, example: '100.00' },
      priceSource: { type: 'string', enum: [...PRICE_SOURCES] },
      quantity: {
        type: 'string',
        pattern: DECIMAL,
        example: '0.600',
        description: 'Shares, rounded down to the configured precision.',
      },
      estimatedValue: {
        type: 'string',
        pattern: MONEY,
        example: '60.00',
        description: 'quantity x price, in cents.',
      },
      residualAmount: {
        type: 'string',
        pattern: MONEY,
        example: '0.00',
        description: 'Cash left over because the quantity was rounded down.',
      },
    },
  },
  Order: {
    type: 'object',
    additionalProperties: false,
    required: [
      'orderId',
      'partnerId',
      'orderType',
      'status',
      'currency',
      'totalAmount',
      'quantityPrecision',
      'lines',
      'totals',
      'execution',
      'warnings',
      'createdAt',
    ],
    properties: {
      orderId: { type: 'string', format: 'uuid' },
      partnerId: { type: 'string', example: 'partner-a' },
      orderType: { type: 'string', enum: [...ORDER_TYPES] },
      status: { type: 'string', enum: [...ORDER_STATUSES] },
      currency: { type: 'string', enum: [...SUPPORTED_CURRENCIES] },
      totalAmount: { type: 'string', pattern: MONEY, example: '100.00' },
      quantityPrecision: { type: 'integer', minimum: 0, maximum: 10, example: 3 },
      lines: {
        type: 'array',
        minItems: 1,
        items: { $ref: '#/components/schemas/OrderLine' },
      },
      totals: {
        type: 'object',
        additionalProperties: false,
        required: ['allocatedAmount', 'estimatedValue', 'residualAmount'],
        properties: {
          allocatedAmount: { type: 'string', pattern: MONEY },
          estimatedValue: { type: 'string', pattern: MONEY },
          residualAmount: { type: 'string', pattern: MONEY },
        },
      },
      execution: {
        type: 'object',
        additionalProperties: false,
        required: ['executeAt', 'timeZone', 'reason'],
        properties: {
          executeAt: {
            type: 'string',
            format: 'date-time',
            example: '2026-11-23T09:30:00.000-05:00',
          },
          timeZone: { type: 'string', example: 'America/New_York' },
          reason: {
            type: 'string',
            enum: [...EXECUTION_REASONS],
          },
        },
      },
      warnings: { type: 'array', items: { type: 'string' } },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },
  OrderPage: {
    type: 'object',
    additionalProperties: false,
    required: ['data', 'pagination'],
    properties: {
      data: { type: 'array', items: { $ref: '#/components/schemas/Order' } },
      pagination: {
        type: 'object',
        additionalProperties: false,
        required: ['limit', 'offset', 'total'],
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: ORDER_LIMITS.maxPageSize },
          offset: { type: 'integer', minimum: 0 },
          total: { type: 'integer', minimum: 0 },
        },
      },
    },
  },
  HealthLive: {
    type: 'object',
    additionalProperties: false,
    required: ['status', 'uptimeSeconds', 'timestamp'],
    properties: {
      status: { type: 'string', enum: ['ok'] },
      uptimeSeconds: { type: 'integer', minimum: 0 },
      timestamp: { type: 'string', format: 'date-time' },
    },
  },
  HealthReady: {
    type: 'object',
    additionalProperties: false,
    required: ['status', 'timestamp'],
    properties: {
      status: { type: 'string', enum: ['ready', 'draining'] },
      timestamp: { type: 'string', format: 'date-time' },
    },
  },
  Error: {
    type: 'object',
    additionalProperties: false,
    required: ['error', 'requestId'],
    properties: {
      error: {
        type: 'object',
        additionalProperties: false,
        required: ['code', 'message', 'details'],
        properties: {
          code: {
            type: 'string',
            enum: [...ERROR_CODES],
            description: 'Stable, machine-readable error code. Branch on this, not on message.',
          },
          message: { type: 'string', description: 'Human-readable explanation and guidance.' },
          details: {
            type: 'array',
            description: 'Per-field problems (validation errors); empty otherwise.',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['path', 'message'],
              properties: { path: { type: 'string' }, message: { type: 'string' } },
            },
          },
        },
      },
      requestId: { type: 'string' },
    },
  },
});
