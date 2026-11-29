/**
 * Request validation for the order endpoints. Each schema lists its fields and rules;
 * the message helpers live in schema-helpers.ts and decimal.schema.ts.
 *
 * Invalid input never reaches the service: parseOrThrow (parse.ts) turns every problem
 * into one 400 VALIDATION_ERROR that lists all of them at once.
 */
import { z } from 'zod';
import { ORDER_TYPES, SUPPORTED_CURRENCIES } from '../types/order.enums';
import { Decimal } from '../utils/decimal';
import { positiveDecimal } from './decimal.schema';
import { digitsInteger, oneOf, requiredOr, strictFields } from './schema-helpers';

/** Upper bounds are sanity limits for the POC, not business rules. */
export const ORDER_LIMITS = {
  maxTotalAmount: '1000000000', // USD 1bn
  maxMarketPrice: '1000000',
  maxPortfolioSize: 100,
  maxPageSize: 100,
  defaultPageSize: 20,
} as const;

/**
 * Exchange tickers, max 12 characters: a letter, then letters/digits, optionally one "."
 * or "-" share-class suffix (e.g. BRK.B, BF-B). Rejects nonsense such as "A.-.-".
 */
const SYMBOL_PATTERN = /^(?=.{1,12}$)[A-Z][A-Z0-9]*(?:[.-][A-Z0-9]+)?$/;

// ---------------------------------------------------------------------------
// POST /api/v1/orders
// ---------------------------------------------------------------------------

/** One stock in the model portfolio. */
const portfolioItemSchema = strictFields(
  {
    symbol: z
      .string({ error: requiredOr('a ticker string such as "AAPL"') })
      .trim()
      .toUpperCase()
      .regex(SYMBOL_PATTERN, 'must be a ticker such as "AAPL" or "BRK.B" (max 12 characters)'),
    allocation: positiveDecimal({ maxDecimals: 4, max: '100' }),
    marketPrice: positiveDecimal({ maxDecimals: 4, max: ORDER_LIMITS.maxMarketPrice }).optional(),
  },
  'an object with symbol and allocation',
);

/** Request body. Field rules first, then the rules across the whole portfolio. */
export const createOrderSchema = strictFields(
  {
    orderType: oneOf(ORDER_TYPES),
    totalAmount: positiveDecimal({ maxDecimals: 2, max: ORDER_LIMITS.maxTotalAmount }),
    currency: oneOf(
      SUPPORTED_CURRENCIES,
      `${SUPPORTED_CURRENCIES.join(', ')} (the only supported currency)`,
    ).default('USD'),
    portfolio: z
      .array(portfolioItemSchema, {
        error: requiredOr('an array of { symbol, allocation, marketPrice? } objects'),
      })
      .min(1, 'must contain at least one stock')
      .max(
        ORDER_LIMITS.maxPortfolioSize,
        `must contain at most ${ORDER_LIMITS.maxPortfolioSize} stocks`,
      ),
  },
  'a JSON object with orderType, totalAmount and portfolio',
).superRefine((order, ctx) => {
  for (const issue of [
    ...duplicateSymbolIssues(order.portfolio),
    ...allocationTotalIssues(order.portfolio),
  ]) {
    ctx.addIssue({ code: 'custom', ...issue });
  }
});

// ---------------------------------------------------------------------------
// GET /api/v1/orders and GET /api/v1/orders/:orderId
// ---------------------------------------------------------------------------

/** History query: limit (1-100, default 20), offset (default 0), optional orderType. */
export const listOrdersQuerySchema = strictFields(
  {
    limit: digitsInteger(
      1,
      ORDER_LIMITS.maxPageSize,
      `must be an integer from 1 to ${ORDER_LIMITS.maxPageSize}`,
    ).default(ORDER_LIMITS.defaultPageSize),
    offset: digitsInteger(0, Number.MAX_SAFE_INTEGER, 'must be an integer of 0 or more').default(0),
    orderType: oneOf(ORDER_TYPES).optional(),
  },
  'query parameters',
);

/** Path parameter: must be a UUID. */
export const orderIdParamSchema = z.object({
  orderId: z.uuid({
    error: 'must be a valid order id (UUID), as returned when the order was created',
  }),
});

// ---------------------------------------------------------------------------
// Rules across the whole portfolio (run after every field is valid)
// ---------------------------------------------------------------------------

interface PortfolioIssue {
  readonly path: (string | number)[];
  readonly message: string;
}

type PortfolioLine = Readonly<{ symbol: string; allocation: Decimal }>;

/** Each symbol may appear once (symbols are already upper-cased, so "aapl" = "AAPL"). */
const duplicateSymbolIssues = (portfolio: readonly PortfolioLine[]): PortfolioIssue[] => {
  const firstIndexBySymbol = new Map<string, number>();
  const issues: PortfolioIssue[] = [];
  portfolio.forEach((item, index) => {
    const firstIndex = firstIndexBySymbol.get(item.symbol);
    if (firstIndex === undefined) {
      firstIndexBySymbol.set(item.symbol, index);
      return;
    }
    issues.push({
      path: ['portfolio', index, 'symbol'],
      message: `duplicate symbol "${item.symbol}" (already at portfolio[${firstIndex}]); combine them into one entry`,
    });
  });
  return issues;
};

/** Allocations must add up to exactly 100; the message says how far off they are. */
const allocationTotalIssues = (portfolio: readonly PortfolioLine[]): PortfolioIssue[] => {
  const total = portfolio.reduce((sum, item) => sum.plus(item.allocation), new Decimal(0));
  if (total.eq(100)) return [];

  const gap = total.lt(100)
    ? `${new Decimal(100).minus(total).toString()} short`
    : `${total.minus(100).toString()} over`;
  return [
    {
      path: ['portfolio'],
      message: `allocations must add up to exactly 100 (got ${total.toString()}, ${gap})`,
    },
  ];
};
