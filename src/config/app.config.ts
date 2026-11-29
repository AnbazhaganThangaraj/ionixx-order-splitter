/**
 * Application configuration: reads environment variables (and .env, loaded in server.ts),
 * validates them with Zod, and returns one typed, read-only AppConfig.
 *
 * - Every setting is documented in docs/CONFIGURATION.md; .env.example has local defaults.
 * - Invalid values stop startup with a list of every problem (fail fast).
 * - Authentication fails closed: no API keys and no explicit AUTH_DISABLED=true -> refuse
 *   to start; AUTH_DISABLED is refused in production (rules in api-keys.ts).
 * Nothing else reads process.env: the rest of the code receives AppConfig.
 */
import { DateTime } from 'luxon';
import { z } from 'zod';
import { type ApiKeyEntry, authSettingIssues, parseKeyList } from './api-keys';
import { minutesSinceMidnight, parseTimeOfDay } from '../utils/time';
import { type DigitsIntegerSchema, digitsInteger } from '../validators/schema-helpers';

const POSITIVE_DECIMAL = /^(?!0+(\.0+)?$)\d+(\.\d+)?$/;

const isValidTimeZone = (zone: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

/** Whole-number setting within [min, max] (plain digits only), with a default. */
const integerSetting = (
  min: number,
  max: number,
  fallback: number,
): z.ZodDefault<DigitsIntegerSchema> =>
  digitsInteger(min, max, `must be a whole number from ${min} to ${max}`).default(fallback);

const timeOfDaySetting = (fallback: string): z.ZodDefault<z.ZodString> =>
  z
    .string()
    .refine((value) => parseTimeOfDay(value) !== undefined, 'must be HH:mm (24h)')
    .default(fallback);

/** Comma-separated "YYYY-MM-DD" dates, e.g. "2026-11-26,2026-12-25"; real calendar dates only. */
const dateListSetting = (): z.ZodDefault<
  z.ZodPipe<z.ZodString, z.ZodTransform<string[], string>>
> =>
  z
    .string()
    .refine(
      (value) =>
        value
          .split(',')
          .map((part) => part.trim())
          .filter((part) => part !== '')
          .every((part) => /^\d{4}-\d{2}-\d{2}$/.test(part) && DateTime.fromISO(part).isValid),
      'must be comma-separated dates in YYYY-MM-DD format, e.g. "2026-11-26,2026-12-25"',
    )
    .transform((value) =>
      value
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== ''),
    )
    .default([]);

const minutesOf = (time: string): number => {
  const parsed = parseTimeOfDay(time);
  return parsed === undefined ? Number.NaN : minutesSinceMidnight(parsed);
};

/**
 * Environment schema. Every setting has a safe default so the app runs from a
 * clean clone, but any value that IS supplied must be valid — otherwise the
 * process refuses to start (fail fast) instead of calculating with bad config.
 */
const envSchema = z
  .object({
    // 0 = any free port (used by tests); the real port is logged at startup.
    PORT: integerSetting(0, 65535, 3000),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    DEFAULT_STOCK_PRICE: z
      .string()
      .regex(POSITIVE_DECIMAL, 'must be a positive decimal number, e.g. "100" or "100.00"')
      .default('100'),
    QUANTITY_PRECISION: integerSetting(0, 10, 3),
    MARKET_TIMEZONE: z
      .string()
      .refine(isValidTimeZone, 'must be a valid IANA time zone, e.g. "America/New_York"')
      .default('America/New_York'),
    MARKET_OPEN_TIME: timeOfDaySetting('09:30'),
    MARKET_CLOSE_TIME: timeOfDaySetting('16:00'),
    MARKET_HOLIDAYS: dateListSetting(),
    TRUST_PROXY: integerSetting(0, 10, 0),
    API_KEYS: z.string().transform(parseKeyList('plaintext')).default([]),
    API_KEY_HASHES: z.string().transform(parseKeyList('hash')).default([]),
    AUTH_DISABLED: z
      .enum(['true', 'false'], { error: 'must be "true" or "false"' })
      .default('false')
      .transform((value) => value === 'true'),
    RATE_LIMIT_WINDOW_MS: integerSetting(1000, 3_600_000, 60_000),
    RATE_LIMIT_MAX: integerSetting(1, 100_000, 100),
    PARTNER_RATE_LIMIT_MAX: integerSetting(1, 1_000_000, 600),
    IDEMPOTENCY_TTL_SECONDS: integerSetting(60, 604_800, 86_400),
    MAX_IDEMPOTENCY_KEYS: integerSetting(1, 10_000_000, 50_000),
    MAX_STORED_ORDERS: integerSetting(1, 10_000_000, 100_000),
    SHUTDOWN_DELAY_MS: integerSetting(0, 60_000, 0),
    SHUTDOWN_TIMEOUT_MS: integerSetting(1_000, 120_000, 10_000),
  })
  .refine((env) => minutesOf(env.MARKET_OPEN_TIME) < minutesOf(env.MARKET_CLOSE_TIME), {
    message: 'MARKET_OPEN_TIME must be earlier than MARKET_CLOSE_TIME',
    path: ['MARKET_OPEN_TIME'],
  })
  .superRefine((env, ctx) => {
    const issues = authSettingIssues({
      nodeEnv: env.NODE_ENV,
      authDisabled: env.AUTH_DISABLED,
      keys: [...env.API_KEYS, ...env.API_KEY_HASHES],
    });
    for (const issue of issues) ctx.addIssue({ code: 'custom', ...issue });
  });

/** Validated settings, grouped by concern; passed to createApp and the server. */
export interface AppConfig {
  readonly port: number;
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  readonly order: {
    /** Price used when the partner does not supply a market price (decimal string). */
    readonly defaultStockPrice: string;
    /** Max decimal places allowed for share quantities. */
    readonly quantityPrecision: number;
    /** Decimal places for monetary amounts (USD cents). Not configurable on purpose. */
    readonly moneyPrecision: number;
  };
  readonly market: {
    readonly timeZone: string;
    readonly openTime: string;
    readonly closeTime: string;
    /** Exchange holidays, "YYYY-MM-DD" in the market time zone. */
    readonly holidays: readonly string[];
  };
  readonly idempotency: {
    /** How long a completed request can be replayed with the same Idempotency-Key. */
    readonly ttlSeconds: number;
    /** Max keys remembered; the oldest is dropped beyond this (bounds memory). */
    readonly maxKeys: number;
  };
  readonly storage: {
    /** Max orders kept in memory; new orders get 503 STORAGE_FULL beyond this. */
    readonly maxOrders: number;
  };
  readonly shutdown: {
    /** On SIGTERM, keep serving (readiness 503) this long before closing, so load balancers stop routing. */
    readonly delayMs: number;
    /** Then allow in-flight requests this long to finish before forcing the exit. */
    readonly timeoutMs: number;
  };
  readonly auth: {
    /** True only when AUTH_DISABLED=true was set explicitly (never allowed in production). */
    readonly disabled: boolean;
    readonly apiKeys: readonly ApiKeyEntry[];
    /** True when plaintext keys were supplied via API_KEYS (fine locally, discouraged in production). */
    readonly plaintextKeysConfigured: boolean;
  };
  readonly http: {
    /** Number of reverse proxies / load balancers in front of the app (0 = none). */
    readonly trustProxyHops: number;
    /** Failed-authentication attempts per client IP, and requests per partner, per window. */
    readonly rateLimit: {
      readonly windowMs: number;
      readonly max: number;
      readonly partnerMax: number;
    };
  };
}

/** Thrown by loadConfig when settings are invalid; server.ts prints it and exits with 1. */
export class ConfigError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid configuration:\n  - ${issues.join('\n  - ')}`);
    this.name = 'ConfigError';
  }
}

/** Treat empty strings as "not set" so `FOO=` in a .env falls back to the default. */
const withoutEmptyValues = (env: NodeJS.ProcessEnv): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && entry[1] !== '',
    ),
  );

/** Validates `env` (process.env by default; tests pass their own) into an AppConfig. */
export const loadConfig = (env: NodeJS.ProcessEnv = process.env): AppConfig => {
  const result = envSchema.safeParse(withoutEmptyValues(env));
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`),
    );
  }
  const parsed = result.data;
  return {
    port: parsed.PORT,
    nodeEnv: parsed.NODE_ENV,
    logLevel: parsed.LOG_LEVEL,
    order: {
      defaultStockPrice: parsed.DEFAULT_STOCK_PRICE,
      quantityPrecision: parsed.QUANTITY_PRECISION,
      moneyPrecision: 2,
    },
    market: {
      timeZone: parsed.MARKET_TIMEZONE,
      openTime: parsed.MARKET_OPEN_TIME,
      closeTime: parsed.MARKET_CLOSE_TIME,
      holidays: parsed.MARKET_HOLIDAYS,
    },
    idempotency: {
      ttlSeconds: parsed.IDEMPOTENCY_TTL_SECONDS,
      maxKeys: parsed.MAX_IDEMPOTENCY_KEYS,
    },
    storage: {
      maxOrders: parsed.MAX_STORED_ORDERS,
    },
    shutdown: {
      delayMs: parsed.SHUTDOWN_DELAY_MS,
      timeoutMs: parsed.SHUTDOWN_TIMEOUT_MS,
    },
    auth: {
      disabled: parsed.AUTH_DISABLED,
      apiKeys: [...parsed.API_KEYS, ...parsed.API_KEY_HASHES],
      plaintextKeysConfigured: parsed.API_KEYS.length > 0,
    },
    http: {
      trustProxyHops: parsed.TRUST_PROXY,
      rateLimit: {
        windowMs: parsed.RATE_LIMIT_WINDOW_MS,
        max: parsed.RATE_LIMIT_MAX,
        partnerMax: parsed.PARTNER_RATE_LIMIT_MAX,
      },
    },
  };
};
