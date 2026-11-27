import type { KeyedHasher } from '../security/keyed-hasher.js';

/** Top-level key families. Each has its own TTL policy (docs/redis.md). */
/** `scache`: semantic response cache payloads (encrypted coach answers, TTL = AI_SEMANTIC_CACHE_TTL_SECONDS). */
export type RedisNamespace = 'rl' | 'ai-rl' | 'lock' | 'idem' | 'jti' | 'scache';

const SCOPE_PATTERN = /^[a-z0-9][a-z0-9_.-]{0,47}$/;

/**
 * Builds every Redis key: `<prefix>:<namespace>:<scope>:<digest>`.
 *
 * The caller-supplied identifier (an IP address, an e-mail + IP pair, a user id, a client idempotency key, a token
 * id) is never written to Redis as-is: it is replaced by an HMAC-SHA256 digest keyed with the server's HMAC
 * secret. So a Redis dump or `MONITOR` session reveals no e-mail address or IP, keys have a fixed length whatever
 * the input, and an attacker who controls the identifier cannot craft keys that land in another namespace.
 * The scope is a fixed label from code (a limiter or operation name), never user input.
 */
export class RedisKeyspace {
  constructor(
    private readonly prefix: string,
    private readonly hasher: KeyedHasher,
  ) {}

  key(namespace: RedisNamespace, scope: string, identifier: string): string {
    if (!SCOPE_PATTERN.test(scope)) throw new Error(`Invalid Redis key scope "${scope}"`);
    // The namespace and scope are part of the HMAC input, so equal identifiers in different scopes never share a digest.
    const digest = this.hasher.digest(`redis-key:v1\n${namespace}\n${scope}\n${identifier}`);
    return `${this.prefix}:${namespace}:${scope}:${digest}`;
  }
}
