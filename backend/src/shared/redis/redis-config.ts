import { isIP } from 'node:net';
import { z } from 'zod';

/**
 * Redis connection settings. Redis is optional: with `REDIS_URL` unset every consumer keeps its in-process
 * implementation (exact for a single instance, which is how the API runs today).
 */
export interface RedisConfig {
  /** Full connection URL, credentials included. Never logged, never returned, never put in an error message. */
  url: string;
  /** True for `rediss://` (TLS). Safe to log. */
  tls: boolean;
  /** Host name only (no credentials, no port). Safe to log. */
  host: string;
  /** Every key this process writes starts with `<keyPrefix>:`, so environments sharing one server never collide. */
  keyPrefix: string;
  connectTimeoutMs: number;
  /** Upper bound for one command. Redis sits on hot request paths, so this is short on purpose. */
  commandTimeoutMs: number;
  healthCheckIntervalMs: number;
  /** Ceiling for the exponential reconnect back-off. */
  maxReconnectDelayMs: number;
}

const integer = (fallback: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

const schema = z.object({
  REDIS_URL: z.string().optional(),
  REDIS_KEY_PREFIX: z.string().optional(),
  REDIS_CONNECT_TIMEOUT_MS: integer(5_000, 250, 30_000),
  REDIS_COMMAND_TIMEOUT_MS: integer(500, 20, 10_000),
  REDIS_HEALTH_CHECK_INTERVAL_MS: integer(15_000, 1_000, 300_000),
  REDIS_MAX_RECONNECT_DELAY_MS: integer(10_000, 500, 120_000),
});

const KEY_PREFIX_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}(?::[a-z0-9][a-z0-9_-]{0,31}){0,2}$/;

/**
 * Plain `redis://` is only acceptable where traffic never leaves a private network: a bare service name (Render
 * Key Value's internal URL and Docker Compose service names have no dots), localhost, or a private address. Any
 * other host must use `rediss://` in production, so credentials and keys never cross the internet in clear text.
 */
export function isPrivateRedisHost(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (bare === 'localhost' || (!bare.includes('.') && isIP(bare) === 0)) return true;
  if (isIP(bare) === 4) {
    const [a = 0, b = 0] = bare.split('.').map(Number);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  if (isIP(bare) === 6) return bare === '::1' || bare.startsWith('fc') || bare.startsWith('fd');
  return false;
}

/**
 * Reads the `REDIS_*` variables. Returns `config: null` when Redis is not configured. Issues name the variable and
 * the rule only; the URL (which carries the password) is never echoed, not even in part.
 */
export function parseRedisConfig(
  env: Record<string, string | undefined>,
  options: { isProduction: boolean; nodeEnv: string },
): { config: RedisConfig | null; issues: string[] } {
  const result = schema.safeParse(env);
  if (!result.success) {
    return {
      config: null,
      issues: result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
    };
  }
  const parsed = result.data;
  const raw = parsed.REDIS_URL?.trim();
  if (!raw) return { config: null, issues: [] };

  const issues: string[] = [];
  let url: URL | null = null;
  try {
    url = new URL(raw);
  } catch {
    issues.push('REDIS_URL: must be a redis:// or rediss:// URL');
  }
  if (url && url.protocol !== 'redis:' && url.protocol !== 'rediss:') {
    issues.push('REDIS_URL: must be a redis:// or rediss:// URL');
  }
  if (url && !url.hostname) issues.push('REDIS_URL: must include a host');

  const tls = url?.protocol === 'rediss:';
  const host = url?.hostname ?? '';
  if (url && options.isProduction && !tls && host && !isPrivateRedisHost(host)) {
    issues.push(
      'REDIS_URL: production must use rediss:// (TLS) unless the host is on a private network ' +
        '(an internal service name, localhost or a private address)',
    );
  }

  const keyPrefix = parsed.REDIS_KEY_PREFIX?.trim() || `onusfit:${options.nodeEnv}`;
  if (!KEY_PREFIX_PATTERN.test(keyPrefix)) {
    issues.push(
      'REDIS_KEY_PREFIX: up to three ":"-separated segments of lowercase letters, digits, "_" or "-"',
    );
  }

  if (issues.length > 0 || !url) return { config: null, issues };
  return {
    config: {
      url: raw,
      tls,
      host,
      keyPrefix,
      connectTimeoutMs: parsed.REDIS_CONNECT_TIMEOUT_MS,
      commandTimeoutMs: parsed.REDIS_COMMAND_TIMEOUT_MS,
      healthCheckIntervalMs: parsed.REDIS_HEALTH_CHECK_INTERVAL_MS,
      maxReconnectDelayMs: parsed.REDIS_MAX_RECONNECT_DELAY_MS,
    },
    issues: [],
  };
}
