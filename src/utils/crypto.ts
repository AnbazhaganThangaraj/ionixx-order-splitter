/** Hashing helpers: API key hashes, and request-body fingerprints for idempotency. */
import { createHash } from 'node:crypto';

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
