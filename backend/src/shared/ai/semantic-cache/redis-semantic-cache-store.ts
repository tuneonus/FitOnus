import { hkdfSync } from 'node:crypto';
import { RedisOperationError, RedisScript, type RedisGateway } from '../../redis/redis-gateway.js';
import type { RedisKeyspace } from '../../redis/redis-keyspace.js';
import { DELETE_KEY } from '../../redis/redis-window-counter.js';
import { decryptSecret, encryptSecret } from '../../security/encryption.js';
import type { SemanticCachePayloadStore } from './semantic-cache.types.js';

/** SET with its expiry in the same command: a payload can never exist without a TTL. */
export const SEMANTIC_CACHE_PUT = new RedisScript(
  'semantic_cache_put',
  `redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
return 1`,
);

export const SEMANTIC_CACHE_GET = new RedisScript('semantic_cache_get', `return redis.call('GET', KEYS[1])`);

/** Deletes run in parallel batches of this size (single-key commands stay valid on a clustered Redis). */
const DELETE_BATCH = 50;

/**
 * Stores sealed semantic-cache payloads in Redis under `<prefix>:scache:entry:<hmac(entryId)>`, one key per entry,
 * each with its own TTL. Every call goes through the Phase 02 gateway, so it is bounded by the command timeout,
 * labelled in the Redis metrics and fails with `RedisOperationError` (the cache treats that as a miss/skip).
 */
export class RedisSemanticCacheStore implements SemanticCachePayloadStore {
  constructor(
    private readonly gateway: RedisGateway,
    private readonly keyspace: RedisKeyspace,
  ) {}

  isAvailable(): boolean {
    return this.gateway.isAvailable();
  }

  async put(entryId: string, sealed: string, ttlMs: number): Promise<void> {
    if (!Number.isInteger(ttlMs) || ttlMs < 1) throw new RangeError('TTL must be a positive integer (ms)');
    await this.gateway.evalScript(
      'semantic_cache.set',
      SEMANTIC_CACHE_PUT,
      [this.key(entryId)],
      [sealed, String(ttlMs)],
    );
  }

  async get(entryId: string): Promise<string | null> {
    const reply = await this.gateway.evalScript(
      'semantic_cache.get',
      SEMANTIC_CACHE_GET,
      [this.key(entryId)],
      [],
    );
    // A missing key comes back as null (node-redis maps a Lua `false`/nil reply to null).
    if (reply === null || reply === undefined || reply === false) return null;
    if (typeof reply !== 'string') throw new RedisOperationError('semantic_cache.get', 'reply');
    return reply;
  }

  async delete(entryIds: readonly string[]): Promise<void> {
    for (let i = 0; i < entryIds.length; i += DELETE_BATCH) {
      const batch = entryIds.slice(i, i + DELETE_BATCH);
      await Promise.all(
        batch.map((id) => this.gateway.evalScript('semantic_cache.delete', DELETE_KEY, [this.key(id)], [])),
      );
    }
  }

  private key(entryId: string): string {
    return this.keyspace.key('scache', 'entry', entryId);
  }
}

/** The decrypted payload: the answer plus everything a hit is validated against. */
export interface SemanticCachePayload {
  /** Payload format version. */
  readonly v: 1;
  /** Entry id; must equal the id of the index row that pointed here. */
  readonly id: string;
  /** Owner (user id). Inside the ciphertext, so a payload copied under another entry or user is detected. */
  readonly u: string;
  readonly feature: string;
  readonly partitionKey: string;
  readonly embeddingSpace: string;
  readonly generationModel: string;
  readonly promptVersion: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly value: unknown;
  readonly usage: {
    readonly model: string;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedTokens: number;
    readonly thinkingTokens: number;
  } | null;
}

/**
 * Encrypts cached answers with AES-256-GCM. A coach answer can describe a member's health, diet and training, and
 * Redis may be a managed third-party service whose memory can be dumped, so answers are never stored in clear.
 * GCM also authenticates: a payload edited in Redis fails to open and is treated as a miss.
 */
export class SemanticCacheCipher {
  private readonly key: string;

  constructor(secret: string) {
    // Domain-separated sub-key: the HMAC secret is never used directly, and this key differs from every other
    // sub-key derived from it (e.g. the coach stream replay key).
    this.key = Buffer.from(hkdfSync('sha256', secret, 'onusfit-redis', 'semantic-cache:v1', 32)).toString(
      'hex',
    );
  }

  seal(payload: SemanticCachePayload): string {
    return JSON.stringify(encryptSecret(JSON.stringify(payload), this.key));
  }

  /** The payload, or null when it does not decrypt or does not have the expected shape. */
  open(sealed: string): SemanticCachePayload | null {
    try {
      const parsed = JSON.parse(decryptSecret(sealed, this.key)) as Partial<SemanticCachePayload> | null;
      if (
        !parsed ||
        parsed.v !== 1 ||
        typeof parsed.id !== 'string' ||
        typeof parsed.u !== 'string' ||
        typeof parsed.feature !== 'string' ||
        typeof parsed.partitionKey !== 'string' ||
        typeof parsed.embeddingSpace !== 'string' ||
        typeof parsed.generationModel !== 'string' ||
        typeof parsed.promptVersion !== 'string' ||
        typeof parsed.createdAt !== 'number' ||
        typeof parsed.expiresAt !== 'number' ||
        !('value' in parsed)
      ) {
        return null;
      }
      return parsed as SemanticCachePayload;
    } catch {
      return null;
    }
  }
}
