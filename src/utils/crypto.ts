/** Hashing helpers: API key hashes, and request-body fingerprints for idempotency. */
import { createHash } from 'node:crypto';
import { Decimal } from './decimal';

/** SHA-256 digest of a UTF-8 string. */
export const sha256 = (value: string): Buffer =>
  createHash('sha256').update(value, 'utf8').digest();

export const sha256Hex = (value: string): string => sha256(value).toString('hex');

/**
 * Hash stored for an API key. SHA-256 (not bcrypt) is appropriate because keys are
 * long random values, not human passwords, so they cannot be brute-forced from the hash.
 */
export const hashApiKey = (key: string): string => sha256Hex(key);

/**
 * JSON with object keys sorted recursively, so {"a":1,"b":2} and {"b":2,"a":1}
 * serialise identically. Used to fingerprint request bodies.
 */
export const stableStringify = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
};

const PLAIN_DECIMAL = /^-?\d+(\.\d+)?$/;

/**
 * Fingerprint of a JSON request body for idempotency. Key order does not matter, and
 * amounts written differently but meaning the same number count as the same body:
 * 100, "100" and "100.00" all fingerprint alike. Other strings are compared exactly.
 */
export const fingerprintBody = (body: unknown): string =>
  sha256Hex(stableStringify(normaliseNumbers(body)));

const normaliseNumbers = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(normaliseNumbers);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        normaliseNumbers(item),
      ]),
    );
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Decimal(value).toFixed();
  }
  if (typeof value === 'string' && PLAIN_DECIMAL.test(value)) {
    return new Decimal(value).toFixed();
  }
  return value;
};
