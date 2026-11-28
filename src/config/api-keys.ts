/**
 * Partner API keys in configuration: parsing API_KEYS / API_KEY_HASHES, and the
 * authentication safety rules checked at startup. Used by app.config.ts.
 *
 * Keys are only ever kept as SHA-256 hashes; error messages never echo a key.
 */
import type { z } from 'zod';
import { hashApiKey } from '../utils/crypto';

const PARTNER_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const MIN_API_KEY_LENGTH = 24;
const SHA256_HEX = /^[a-f0-9]{64}$/;

export interface ApiKeyEntry {
  readonly partnerId: string;
  /** SHA-256 of the API key, hex. Plaintext keys are hashed at load and then discarded. */
  readonly keyHash: string;
}

/**
 * Parses "partnerId:value,partnerId:value". Each partner may hold several keys
 * (rotation). For API_KEYS the value is the key itself (development convenience);
 * for API_KEY_HASHES it is the SHA-256 hex digest, so the real key never sits in config.
 */
export const parseKeyList =
  (kind: 'plaintext' | 'hash') =>
  (value: string, ctx: z.RefinementCtx): ApiKeyEntry[] => {
    const entries: ApiKeyEntry[] = [];
    value
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
      .forEach((part, index) => {
        const separator = part.indexOf(':');
        const partnerId = separator > 0 ? part.slice(0, separator) : '';
        const secret = separator > 0 ? part.slice(separator + 1) : '';
        // Never echo the secret itself in error messages.
        if (!PARTNER_ID.test(partnerId)) {
          ctx.addIssue({
            code: 'custom',
            message: `entry ${index + 1} must look like "partnerId:${kind === 'hash' ? 'sha256hex' : 'key'}"`,
          });
        } else if (kind === 'plaintext' && secret.length < MIN_API_KEY_LENGTH) {
          ctx.addIssue({
            code: 'custom',
            message: `key for "${partnerId}" must be at least ${MIN_API_KEY_LENGTH} characters`,
          });
        } else if (kind === 'hash' && !SHA256_HEX.test(secret.toLowerCase())) {
          ctx.addIssue({
            code: 'custom',
            message: `hash for "${partnerId}" must be a 64-character SHA-256 hex digest`,
          });
        } else {
          entries.push({
            partnerId,
            keyHash: kind === 'hash' ? secret.toLowerCase() : hashApiKey(secret),
          });
        }
      });
    return entries;
  };

interface ConfigIssue {
  readonly path: string[];
  readonly message: string;
}

/**
 * Authentication rules across settings:
 *  - the same key must not be configured twice;
 *  - AUTH_DISABLED=true is refused in production, and cannot be combined with keys;
 *  - otherwise at least one key is required (fail closed: running without
 *    authentication must be an explicit, local-only choice, never an accident).
 */
export const authSettingIssues = (settings: {
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly authDisabled: boolean;
  readonly keys: readonly ApiKeyEntry[];
}): ConfigIssue[] => {
  const { nodeEnv, authDisabled, keys } = settings;
  const issues: ConfigIssue[] = [];

  const ownerByHash = new Map<string, string>();
  for (const entry of keys) {
    const owner = ownerByHash.get(entry.keyHash);
    if (owner !== undefined) {
      issues.push({
        path: ['API_KEYS'],
        message: `the same key is configured more than once ("${owner}" and "${entry.partnerId}")`,
      });
    }
    ownerByHash.set(entry.keyHash, entry.partnerId);
  }

  if (authDisabled) {
    if (nodeEnv === 'production') {
      issues.push({
        path: ['AUTH_DISABLED'],
        message: 'AUTH_DISABLED=true is not allowed when NODE_ENV=production',
      });
    }
    if (keys.length > 0) {
      issues.push({
        path: ['AUTH_DISABLED'],
        message: 'AUTH_DISABLED=true cannot be combined with API_KEYS or API_KEY_HASHES',
      });
    }
  } else if (keys.length === 0) {
    issues.push({
      path: ['API_KEYS'],
      message:
        nodeEnv === 'production'
          ? 'API_KEY_HASHES (or API_KEYS) is required when NODE_ENV=production (authentication cannot be disabled)'
          : 'no API keys configured: set API_KEY_HASHES (or API_KEYS), or AUTH_DISABLED=true for local development only ' +
            '(quick start: cp .env.example .env)',
    });
  }
  return issues;
};
