import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { Logger } from '../../logging/logger.js';
import { currentCorrelationId } from '../../logging/request-correlation.js';
import { defaultRedisMetrics, type RedisMetricsRegistry } from '../../redis/redis-metrics.js';
import type { KeyedHasher } from '../../security/keyed-hasher.js';
import { semanticCacheFields, type SemanticCacheOutcome } from '../ai-observability.js';
import { defaultAiMetrics } from '../ai-metrics.js';
import { embeddingSpaceOf } from '../query-embedding.js';
import type { SemanticCacheConfig } from './semantic-cache-config.js';
import type { SemanticCacheMetrics } from './semantic-cache-metrics.js';
import type { SemanticCacheCipher, SemanticCachePayload } from './redis-semantic-cache-store.js';
import { SEMANTIC_CACHE_DIMENSIONS } from './pg-semantic-cache-index.js';
import type {
  CachedGenerationUsage,
  SemanticCache,
  SemanticCacheBypassReason,
  SemanticCacheCandidate,
  SemanticCacheErrorStage,
  SemanticCacheFeature,
  SemanticCacheIndex,
  SemanticCacheLookupResult,
  SemanticCacheMissReason,
  SemanticCachePayloadStore,
  SemanticCacheRejectReason,
  SemanticCacheRequest,
  SemanticCacheStoreSkipReason,
  SemanticCacheStoreTicket,
} from './semantic-cache.types.js';

/** Cosine distance under which a new question counts as already cached (similarity >= 0.998): skip the insert. */
const DUPLICATE_DISTANCE = 0.002;
/** Consecutive lookup failures that open the circuit, and how long it stays open. */
const CIRCUIT_FAILURE_THRESHOLD = 5;
const CIRCUIT_OPEN_MS = 30_000;
/** Global pruning of expired index rows runs at most this often per process, piggybacking on a store. */
const PRUNE_INTERVAL_MS = 10 * 60_000;
const PRUNE_BATCH = 500;

export interface SemanticResponseCacheDeps {
  config: SemanticCacheConfig;
  index: SemanticCacheIndex;
  payloads: SemanticCachePayloadStore;
  cipher: SemanticCacheCipher;
  /** HMAC with the server secret: partition keys and rollout buckets reveal nothing about their inputs. */
  hasher: KeyedHasher;
  /** Prices a hit's avoided call with the admin-managed pricing table (an estimate). Omitted: cost reported as 0. */
  estimateCostUsd?: (
    model: string,
    inputTokens: number,
    outputTokens: number,
    cachedTokens: number,
  ) => number;
  logger?: Pick<Logger, 'info' | 'warn'>;
  metrics?: SemanticCacheMetrics;
  redisMetrics?: RedisMetricsRegistry;
  now?: () => number;
  newId?: () => string;
}

class LookupStageError extends Error {
  constructor(
    readonly stage: SemanticCacheErrorStage,
    options: ErrorOptions,
  ) {
    super(`Semantic cache ${stage} failed`, options);
  }
}

interface SearchOutcome<T> {
  result: SemanticCacheLookupResult<T>;
  durations: { vectorSearchMs?: number; redisReadMs?: number };
  candidates: number;
}

/**
 * Embedding-based response cache.
 *
 * Lookup: the question's embedding is compared (cosine similarity, pgvector) with the questions this member asked
 * before IN THE SAME PARTITION (same prompt version, generation model, embedding space and the exact same fitness
 * context). Candidates at or above the threshold are tried best-first; each one's encrypted answer is read from
 * Redis and validated (owner, scope, versions, expiry, shape) before it is served.
 *
 * Every failure is fail-open: a broken index, an unavailable Redis, a slow lookup or an unreadable payload turns
 * into a bypass or a miss, so the request simply goes to the model as it would without the cache. Nothing here ever
 * throws into the request, and nothing here can turn a failure into a hit.
 */
export class SemanticResponseCache implements SemanticCache {
  private readonly metrics: SemanticCacheMetrics;
  private readonly redisMetrics: RedisMetricsRegistry;
  private readonly now: () => number;
  private readonly newId: () => string;
  private consecutiveFailures = 0;
  private circuitOpenUntil = 0;
  private lastPruneAt = 0;

  constructor(private readonly deps: SemanticResponseCacheDeps) {
    this.metrics = deps.metrics ?? defaultAiMetrics.semanticCache;
    this.redisMetrics = deps.redisMetrics ?? defaultRedisMetrics;
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? randomUUID;
  }

  isEnabled(): boolean {
    return this.deps.config.enabled;
  }

  expectedEmbeddingModel(): string {
    return this.deps.config.embeddingModel;
  }

  inRollout(userId: string): boolean {
    const percent = this.deps.config.rolloutPercent;
    if (percent >= 100) return true;
    if (percent <= 0) return false;
    const digest = Buffer.from(this.deps.hasher.digest(`semantic-cache-rollout:v1\n${userId}`), 'base64url');
    return digest.readUInt32BE(0) % 100 < percent;
  }

  recordBypass(feature: SemanticCacheFeature, reason: SemanticCacheBypassReason): void {
    this.metrics.recordBypass(reason);
    this.log('info', { feature, outcome: 'bypass', reason });
  }

  recordStoreSkip(feature: SemanticCacheFeature, reason: SemanticCacheStoreSkipReason): void {
    this.metrics.recordStoreSkip(reason);
    this.log('info', { feature, outcome: 'store_skipped', reason });
  }

  async lookup<T>(
    request: SemanticCacheRequest,
    parse: (value: unknown) => T | null,
  ): Promise<SemanticCacheLookupResult<T>> {
    const { config } = this.deps;
    const bypass = (reason: SemanticCacheBypassReason): SemanticCacheLookupResult<T> => {
      this.recordBypass(request.feature, reason);
      return { kind: 'bypass', reason };
    };

    if (!config.enabled) return bypass('disabled');
    if (!this.inRollout(request.userId)) return bypass('rollout_excluded');
    const embedding = request.embedding;
    if (
      embedding.model !== config.embeddingModel ||
      embedding.dimensions !== SEMANTIC_CACHE_DIMENSIONS ||
      embedding.vector.length !== SEMANTIC_CACHE_DIMENSIONS
    ) {
      return bypass('embedding_model_mismatch');
    }
    if (this.now() < this.circuitOpenUntil) return bypass('circuit_open');
    if (!this.deps.payloads.isAvailable()) {
      this.redisMetrics.recordFallback('semantic_cache');
      return bypass('redis_unavailable');
    }

    this.metrics.recordLatency('embedding', embedding.durationMs);
    if (request.embeddingComputedForCache) this.metrics.recordCacheOnlyEmbedding(embedding.inputTokens);

    const embeddingSpace = embeddingSpaceOf(embedding);
    const ticket: SemanticCacheStoreTicket = {
      userId: request.userId,
      feature: request.feature,
      partitionKey: this.partitionKey(request, embeddingSpace),
      embeddingSpace,
      vector: embedding.vector,
      generationModel: request.generationModel,
      promptVersion: config.promptVersion,
    };

    const startedAt = performance.now();
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), config.lookupTimeoutMs);
      timer.unref();
    });
    // The search keeps running after a timeout but its result is ignored; it cannot throw (see `search`).
    const outcome = await Promise.race([this.search(ticket, request.generationModel, parse), timedOut]);
    clearTimeout(timer);
    const totalMs = performance.now() - startedAt;
    this.metrics.recordLatency('lookup', totalMs);

    const embeddingSource = request.embeddingComputedForCache ? 'cache_embed' : 'rag_reuse';
    if (outcome === 'timeout') {
      this.noteFailure();
      this.metrics.recordLookup(request.feature, null);
      this.metrics.recordMiss(request.feature, 'lookup_timeout');
      this.log('warn', {
        feature: request.feature,
        outcome: 'miss',
        reason: 'lookup_timeout',
        embeddingSource,
        durations: { totalMs },
      });
      return { kind: 'miss', reason: 'lookup_timeout', bestSimilarity: null, ticket };
    }

    const { result } = outcome;
    const durations = { totalMs, embeddingMs: embedding.durationMs, ...outcome.durations };
    if (result.kind === 'hit') {
      const estimatedCostUsd = result.usage ? this.estimateCost(result.usage) : 0;
      this.metrics.recordLookup(request.feature, result.similarity);
      this.metrics.recordHit({
        feature: request.feature,
        similarity: result.similarity,
        usage: result.usage,
        estimatedCostUsd,
      });
      this.log('info', {
        feature: request.feature,
        outcome: 'hit',
        similarity: result.similarity,
        threshold: config.similarityThreshold,
        candidates: outcome.candidates,
        entryAgeMs: result.ageMs,
        embeddingSource,
        durations,
        ...(result.usage
          ? {
              estimatedTokensSaved:
                result.usage.inputTokens + result.usage.outputTokens + result.usage.thinkingTokens,
              estimatedCostUsdSaved: estimatedCostUsd,
            }
          : {}),
      });
      return result;
    }
    if (result.kind === 'miss') {
      this.metrics.recordLookup(request.feature, result.bestSimilarity);
      this.metrics.recordMiss(request.feature, result.reason);
      this.log(result.reason === 'lookup_error' ? 'warn' : 'info', {
        feature: request.feature,
        outcome: 'miss',
        reason: result.reason,
        bestSimilarity: result.bestSimilarity,
        threshold: config.similarityThreshold,
        candidates: outcome.candidates,
        embeddingSource,
        durations,
      });
    }
    return result;
  }

  async store(
    ticket: SemanticCacheStoreTicket,
    value: unknown,
    usage: CachedGenerationUsage | null,
  ): Promise<{ stored: true } | { stored: false; reason: SemanticCacheStoreSkipReason }> {
    const skip = (reason: SemanticCacheStoreSkipReason) => {
      this.recordStoreSkip(ticket.feature, reason);
      return { stored: false as const, reason };
    };
    const { config } = this.deps;
    if (!config.enabled) return skip('incomplete');
    // The answer must come from the model the ticket was issued for (not a fallback model, not a model switched
    // in the admin console mid-request), or it would be served under the wrong partition.
    if (usage && usage.model !== ticket.generationModel) return skip('model_mismatch');
    let serializedValue: string;
    try {
      serializedValue = JSON.stringify(value);
    } catch {
      return skip('incomplete');
    }
    if (Buffer.byteLength(serializedValue, 'utf8') > config.maxResponseBytes) return skip('too_large');
    if (!this.deps.payloads.isAvailable()) {
      this.redisMetrics.recordFallback('semantic_cache');
      return skip('redis_unavailable');
    }

    const startedAt = performance.now();
    const id = this.newId();
    const createdAt = this.now();
    const ttlMs = config.ttlSeconds * 1_000;
    const payload: SemanticCachePayload = {
      v: 1,
      id,
      u: ticket.userId,
      feature: ticket.feature,
      partitionKey: ticket.partitionKey,
      embeddingSpace: ticket.embeddingSpace,
      generationModel: ticket.generationModel,
      promptVersion: ticket.promptVersion,
      createdAt,
      expiresAt: createdAt + ttlMs,
      value,
      usage: usage
        ? {
            model: usage.model,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            cachedTokens: usage.cachedTokens,
            thinkingTokens: usage.thinkingTokens,
          }
        : null,
    };

    // Payload first, index row second: a reader can only find an entry through the index, so a row is never
    // visible before its payload exists. A payload orphaned by a failed insert is unreachable and expires.
    const writeStartedAt = performance.now();
    try {
      await this.deps.payloads.put(id, this.deps.cipher.seal(payload), ttlMs);
    } catch {
      this.metrics.recordError('redis_write');
      return skip('store_error');
    }
    const redisWriteMs = performance.now() - writeStartedAt;
    this.metrics.recordLatency('redis_write', redisWriteMs);

    let insert: { inserted: boolean; removedIds: string[] };
    try {
      insert = await this.deps.index.insert(
        {
          id,
          userId: ticket.userId,
          feature: ticket.feature,
          partitionKey: ticket.partitionKey,
          embeddingSpace: ticket.embeddingSpace,
          vector: ticket.vector,
          ttlSeconds: config.ttlSeconds,
        },
        { maxEntriesPerUser: config.maxEntriesPerUser, duplicateDistance: DUPLICATE_DISTANCE },
      );
    } catch {
      this.metrics.recordError('index_write');
      await this.deletePayloads([id]);
      return skip('store_error');
    }
    await this.deletePayloads(insert.removedIds);
    if (!insert.inserted) {
      await this.deletePayloads([id]);
      return skip('near_duplicate');
    }

    const storeMs = performance.now() - startedAt;
    this.metrics.recordStore(ticket.feature);
    this.metrics.recordLatency('store', storeMs);
    this.log('info', {
      feature: ticket.feature,
      outcome: 'stored',
      removedEntries: insert.removedIds.length,
      durations: { totalMs: storeMs, redisWriteMs },
    });
    await this.pruneIfDue();
    return { stored: true };
  }

  async invalidateUser(userId: string): Promise<void> {
    try {
      const ids = await this.deps.index.deleteForUser(userId);
      await this.deletePayloads(ids);
      this.metrics.recordInvalidation('user');
      this.log('info', {
        feature: 'coach_chat',
        outcome: 'invalidated',
        reason: 'user',
        removedEntries: ids.length,
      });
    } catch {
      this.metrics.recordError('invalidation');
      this.log('warn', { feature: 'coach_chat', outcome: 'error', reason: 'invalidation' });
    }
  }

  async invalidateFeatures(features: readonly SemanticCacheFeature[], reason: string): Promise<void> {
    try {
      const ids = await this.deps.index.deleteForFeatures(features);
      await this.deletePayloads(ids);
      this.metrics.recordInvalidation('feature');
      for (const feature of features) {
        this.log('info', { feature, outcome: 'invalidated', reason, removedEntries: ids.length });
      }
    } catch {
      this.metrics.recordError('invalidation');
      this.log('warn', { feature: features[0] ?? 'coach_chat', outcome: 'error', reason: 'invalidation' });
    }
  }

  /** Vector search + payload validation. Never throws: every failure becomes a miss. */
  private async search<T>(
    ticket: SemanticCacheStoreTicket,
    generationModel: string,
    parse: (value: unknown) => T | null,
  ): Promise<SearchOutcome<T>> {
    const { config } = this.deps;
    const durations: SearchOutcome<T>['durations'] = {};
    const miss = (
      reason: SemanticCacheMissReason,
      bestSimilarity: number | null,
      candidates: number,
    ): SearchOutcome<T> => ({
      result: { kind: 'miss', reason, bestSimilarity, ticket },
      durations,
      candidates,
    });

    try {
      let candidates: SemanticCacheCandidate[];
      const searchStartedAt = performance.now();
      try {
        candidates = await this.deps.index.findNearest({
          userId: ticket.userId,
          feature: ticket.feature,
          partitionKey: ticket.partitionKey,
          embeddingSpace: ticket.embeddingSpace,
          vector: ticket.vector,
          limit: config.topK,
        });
      } catch (error) {
        throw new LookupStageError('vector_search', { cause: error });
      }
      durations.vectorSearchMs = performance.now() - searchStartedAt;
      this.metrics.recordLatency('vector_search', durations.vectorSearchMs);
      this.consecutiveFailures = 0;

      const ranked = candidates
        .filter((c) => Number.isFinite(c.similarity))
        .sort((a, b) => b.similarity - a.similarity);
      const bestSimilarity = ranked[0]?.similarity ?? null;
      if (ranked.length === 0) return miss('no_candidates', null, 0);
      const qualifying = ranked.filter((c) => c.similarity >= config.similarityThreshold);
      if (qualifying.length === 0) return miss('below_threshold', bestSimilarity, ranked.length);

      let redisReadMs = 0;
      for (const candidate of qualifying) {
        const readStartedAt = performance.now();
        let sealed: string | null;
        try {
          sealed = await this.deps.payloads.get(candidate.id);
        } catch (error) {
          throw new LookupStageError('redis_read', { cause: error });
        } finally {
          const readMs = performance.now() - readStartedAt;
          redisReadMs += readMs;
          this.metrics.recordLatency('redis_read', readMs);
        }
        durations.redisReadMs = redisReadMs;

        const verdict = this.validate(candidate, sealed, ticket, generationModel, parse);
        if (verdict.ok) {
          return {
            result: {
              kind: 'hit',
              value: verdict.value,
              entryId: candidate.id,
              similarity: candidate.similarity,
              ageMs: Math.max(0, this.now() - verdict.payload.createdAt),
              usage: verdict.payload.usage,
            },
            durations,
            candidates: ranked.length,
          };
        }
        this.metrics.recordRejectedCandidate(verdict.reason);
        // A stale or tampered entry is removed so it is not re-read on every lookup.
        await this.removeStaleEntry(candidate.id, verdict.reason === 'payload_missing');
      }
      return miss('candidates_invalid', bestSimilarity, ranked.length);
    } catch (error) {
      const stage = error instanceof LookupStageError ? error.stage : 'vector_search';
      this.metrics.recordError(stage);
      this.noteFailure();
      return miss('lookup_error', null, 0);
    }
  }

  private validate<T>(
    candidate: SemanticCacheCandidate,
    sealed: string | null,
    ticket: SemanticCacheStoreTicket,
    generationModel: string,
    parse: (value: unknown) => T | null,
  ):
    { ok: true; value: T; payload: SemanticCachePayload } | { ok: false; reason: SemanticCacheRejectReason } {
    if (sealed === null) return { ok: false, reason: 'payload_missing' };
    const payload = this.deps.cipher.open(sealed);
    if (!payload) return { ok: false, reason: 'payload_unreadable' };
    // The index row and its payload must agree on everything; any disagreement means the payload was swapped,
    // copied or written by another version, and it is never served.
    if (payload.u !== ticket.userId) return { ok: false, reason: 'owner_mismatch' };
    if (
      payload.id !== candidate.id ||
      payload.feature !== ticket.feature ||
      payload.partitionKey !== ticket.partitionKey ||
      payload.embeddingSpace !== ticket.embeddingSpace
    ) {
      return { ok: false, reason: 'scope_mismatch' };
    }
    if (payload.promptVersion !== this.deps.config.promptVersion)
      return { ok: false, reason: 'version_mismatch' };
    if (payload.generationModel !== generationModel) return { ok: false, reason: 'model_mismatch' };
    if (payload.expiresAt <= this.now()) return { ok: false, reason: 'expired' };
    let value: T | null;
    try {
      value = parse(payload.value);
    } catch {
      value = null;
    }
    if (value === null) return { ok: false, reason: 'invalid_value' };
    return { ok: true, value, payload };
  }

  private partitionKey(request: SemanticCacheRequest, embeddingSpace: string): string {
    return this.deps.hasher.digest(
      [
        'semantic-cache-partition:v1',
        request.userId,
        request.feature,
        this.deps.config.promptVersion,
        request.generationModel,
        embeddingSpace,
        request.exactMatchMaterial,
      ].join('\n'),
    );
  }

  private estimateCost(usage: CachedGenerationUsage): number {
    try {
      const cost = this.deps.estimateCostUsd?.(
        usage.model,
        usage.inputTokens,
        usage.outputTokens,
        usage.cachedTokens,
      );
      return typeof cost === 'number' && Number.isFinite(cost) && cost > 0 ? cost : 0;
    } catch {
      return 0;
    }
  }

  private noteFailure(): void {
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
      this.circuitOpenUntil = this.now() + CIRCUIT_OPEN_MS;
      this.consecutiveFailures = 0;
    }
  }

  private async removeStaleEntry(id: string, payloadAlreadyGone: boolean): Promise<void> {
    try {
      await this.deps.index.deleteByIds([id]);
      if (!payloadAlreadyGone) await this.deletePayloads([id]);
      this.metrics.recordInvalidation('staleEntry');
    } catch {
      // The row expires on its own; a failed clean-up must not affect the request.
    }
  }

  private async deletePayloads(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    try {
      await this.deps.payloads.delete(ids);
    } catch {
      // Orphaned payloads are unreachable (no index row points at them) and expire with their TTL.
    }
  }

  private async pruneIfDue(): Promise<void> {
    const now = this.now();
    if (now - this.lastPruneAt < PRUNE_INTERVAL_MS) return;
    this.lastPruneAt = now;
    try {
      const ids = await this.deps.index.pruneExpired(PRUNE_BATCH);
      await this.deletePayloads(ids);
    } catch {
      // Retried on a later store.
    }
  }

  private log(
    level: 'info' | 'warn',
    fields: Omit<Parameters<typeof semanticCacheFields>[0], 'correlationId' | 'outcome'> & {
      outcome: SemanticCacheOutcome;
    },
  ): void {
    try {
      this.deps.logger?.[level](
        semanticCacheFields({ ...fields, correlationId: currentCorrelationId() }),
        'Semantic cache decision',
      );
    } catch {
      // Fail-open observability.
    }
  }
}
