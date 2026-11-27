import { LatencyWindow, type LatencySummary } from '../../metrics/latency-window.js';
import {
  SEMANTIC_CACHE_BYPASS_REASONS,
  SEMANTIC_CACHE_ERROR_STAGES,
  SEMANTIC_CACHE_FEATURES,
  SEMANTIC_CACHE_MISS_REASONS,
  SEMANTIC_CACHE_REJECT_REASONS,
  SEMANTIC_CACHE_STORE_SKIP_REASONS,
  type CachedGenerationUsage,
} from './semantic-cache.types.js';

/** Similarity of the best candidate per lookup, bucketed so the threshold can be tuned from real traffic. */
export const SIMILARITY_BUCKETS = [
  '<0.80',
  '0.80-0.85',
  '0.85-0.90',
  '0.90-0.93',
  '0.93-0.95',
  '0.95-0.97',
  '0.97-0.99',
  '>=0.99',
] as const;
type SimilarityBucket = (typeof SIMILARITY_BUCKETS)[number];

export function similarityBucket(similarity: number): SimilarityBucket {
  if (similarity < 0.8) return '<0.80';
  if (similarity < 0.85) return '0.80-0.85';
  if (similarity < 0.9) return '0.85-0.90';
  if (similarity < 0.93) return '0.90-0.93';
  if (similarity < 0.95) return '0.93-0.95';
  if (similarity < 0.97) return '0.95-0.97';
  if (similarity < 0.99) return '0.97-0.99';
  return '>=0.99';
}

export type SemanticCacheLatencyStage =
  'lookup' | 'embedding' | 'vector_search' | 'redis_read' | 'redis_write' | 'store';

export interface SemanticCacheFeatureSnapshot {
  readonly lookups: number;
  readonly hits: number;
  readonly misses: number;
  /** hits / lookups (requests that actually searched); bypassed requests are not in the denominator. */
  readonly hitRate: number;
  readonly stores: number;
}

export interface SemanticCacheMetricsSnapshot {
  readonly lookups: number;
  readonly hits: number;
  readonly misses: number;
  readonly hitRate: number;
  readonly stores: number;
  readonly byFeature: Record<string, SemanticCacheFeatureSnapshot>;
  readonly bypassesByReason: Record<string, number>;
  readonly missesByReason: Record<string, number>;
  readonly rejectedCandidatesByReason: Record<string, number>;
  readonly storeSkipsByReason: Record<string, number>;
  readonly errorsByStage: Record<string, number>;
  readonly invalidations: { readonly user: number; readonly feature: number; readonly staleEntry: number };
  readonly similarity: {
    /** Mean similarity of served hits (0 before the first hit). */
    readonly hitAverage: number;
    readonly hitMinimum: number | null;
    readonly bestCandidateHistogram: Record<SimilarityBucket, number>;
  };
  readonly latency: Record<SemanticCacheLatencyStage, LatencySummary>;
  readonly savings: {
    /**
     * Everything below is an ESTIMATE: each hit is assumed to have avoided a call costing what the original
     * generation cost (provider-reported tokens of that call), priced with the admin pricing table. It is not
     * provider billing data: the avoided call never happened, so its exact usage cannot be known.
     */
    readonly basis: 'estimated_from_original_generation_usage';
    readonly actualProviderBilling: 'not_available';
    readonly geminiCallsAvoided: number;
    readonly hitsWithUsageData: number;
    readonly estimatedInputTokensSaved: number;
    readonly estimatedOutputTokensSaved: number;
    readonly estimatedThinkingTokensSaved: number;
    readonly estimatedCachedTokensSaved: number;
    readonly estimatedCostUsdSaved: number;
    /**
     * The cache's own cost: embedding calls made ONLY for the cache (requests whose RAG step did not already embed
     * the question). Provider-reported tokens; requests that reused the RAG embedding add nothing here.
     */
    readonly cacheOnlyEmbeddingCalls: number;
    readonly cacheOnlyEmbeddingInputTokens: number;
  };
}

interface FeatureCounters {
  lookups: number;
  hits: number;
  misses: number;
  stores: number;
}

const counterMap = <K extends string>(keys: readonly K[]): Map<K, number> => new Map(keys.map((k) => [k, 0]));
const ratio = (part: number, whole: number): number =>
  whole > 0 ? Math.round((part / whole) * 10_000) / 10_000 : 0;
const nonZero = (map: Map<string, number>): Record<string, number> =>
  Object.fromEntries([...map].filter(([, value]) => value > 0));
const nonNegative = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0);

/**
 * Process-local, bounded-cardinality semantic cache metrics. Every label comes from a closed list in
 * `semantic-cache.types.ts`; an unknown label is dropped, never stored verbatim. Same persistence model as the rest
 * of `AiMetricsRegistry`: in memory, reset on restart.
 */
export class SemanticCacheMetrics {
  private features = new Map<string, FeatureCounters>();
  private bypasses = counterMap<string>(SEMANTIC_CACHE_BYPASS_REASONS);
  private misses = counterMap<string>(SEMANTIC_CACHE_MISS_REASONS);
  private rejects = counterMap<string>(SEMANTIC_CACHE_REJECT_REASONS);
  private storeSkips = counterMap<string>(SEMANTIC_CACHE_STORE_SKIP_REASONS);
  private errors = counterMap<string>(SEMANTIC_CACHE_ERROR_STAGES);
  private invalidations = { user: 0, feature: 0, staleEntry: 0 };
  private hitSimilaritySum = 0;
  private hitSimilarityMin: number | null = null;
  private histogram = counterMap<SimilarityBucket>(SIMILARITY_BUCKETS);
  private latency = this.freshLatency();
  private savings = this.freshSavings();

  reset(): void {
    this.features = new Map();
    this.bypasses = counterMap(SEMANTIC_CACHE_BYPASS_REASONS);
    this.misses = counterMap(SEMANTIC_CACHE_MISS_REASONS);
    this.rejects = counterMap(SEMANTIC_CACHE_REJECT_REASONS);
    this.storeSkips = counterMap(SEMANTIC_CACHE_STORE_SKIP_REASONS);
    this.errors = counterMap(SEMANTIC_CACHE_ERROR_STAGES);
    this.invalidations = { user: 0, feature: 0, staleEntry: 0 };
    this.hitSimilaritySum = 0;
    this.hitSimilarityMin = null;
    this.histogram = counterMap(SIMILARITY_BUCKETS);
    this.latency = this.freshLatency();
    this.savings = this.freshSavings();
  }

  recordBypass(reason: string): void {
    this.bump(this.bypasses, reason);
  }

  recordLookup(feature: string, bestSimilarity: number | null): void {
    const series = this.feature(feature);
    if (!series) return;
    series.lookups += 1;
    if (bestSimilarity !== null && Number.isFinite(bestSimilarity)) {
      this.histogram.set(
        similarityBucket(bestSimilarity),
        (this.histogram.get(similarityBucket(bestSimilarity)) ?? 0) + 1,
      );
    }
  }

  recordHit(input: {
    feature: string;
    similarity: number;
    usage: CachedGenerationUsage | null;
    estimatedCostUsd: number;
  }): void {
    const series = this.feature(input.feature);
    if (!series) return;
    series.hits += 1;
    this.hitSimilaritySum += input.similarity;
    this.hitSimilarityMin =
      this.hitSimilarityMin === null ? input.similarity : Math.min(this.hitSimilarityMin, input.similarity);
    this.savings.geminiCallsAvoided += 1;
    if (input.usage) {
      this.savings.hitsWithUsageData += 1;
      this.savings.inputTokens += nonNegative(input.usage.inputTokens);
      this.savings.outputTokens += nonNegative(input.usage.outputTokens);
      this.savings.thinkingTokens += nonNegative(input.usage.thinkingTokens);
      this.savings.cachedTokens += nonNegative(input.usage.cachedTokens);
      this.savings.costUsd += nonNegative(input.estimatedCostUsd);
    }
  }

  recordMiss(feature: string, reason: string): void {
    const series = this.feature(feature);
    if (!series) return;
    series.misses += 1;
    this.bump(this.misses, reason);
  }

  recordRejectedCandidate(reason: string): void {
    this.bump(this.rejects, reason);
  }

  recordStore(feature: string): void {
    const series = this.feature(feature);
    if (series) series.stores += 1;
  }

  recordStoreSkip(reason: string): void {
    this.bump(this.storeSkips, reason);
  }

  recordError(stage: string): void {
    this.bump(this.errors, stage);
  }

  recordInvalidation(scope: 'user' | 'feature' | 'staleEntry'): void {
    this.invalidations[scope] += 1;
  }

  recordLatency(stage: SemanticCacheLatencyStage, durationMs: number): void {
    this.latency[stage]?.add(durationMs);
  }

  recordCacheOnlyEmbedding(inputTokens: number): void {
    this.savings.cacheOnlyEmbeddingCalls += 1;
    this.savings.cacheOnlyEmbeddingInputTokens += nonNegative(inputTokens);
  }

  getSnapshot(): SemanticCacheMetricsSnapshot {
    let lookups = 0;
    let hits = 0;
    let misses = 0;
    let stores = 0;
    const byFeature: Record<string, SemanticCacheFeatureSnapshot> = {};
    for (const [name, s] of this.features) {
      lookups += s.lookups;
      hits += s.hits;
      misses += s.misses;
      stores += s.stores;
      byFeature[name] = {
        lookups: s.lookups,
        hits: s.hits,
        misses: s.misses,
        hitRate: ratio(s.hits, s.lookups),
        stores: s.stores,
      };
    }
    const latency = {} as Record<SemanticCacheLatencyStage, LatencySummary>;
    for (const [stage, window] of Object.entries(this.latency) as [
      SemanticCacheLatencyStage,
      LatencyWindow,
    ][]) {
      latency[stage] = window.summary();
    }
    return {
      lookups,
      hits,
      misses,
      hitRate: ratio(hits, lookups),
      stores,
      byFeature,
      bypassesByReason: nonZero(this.bypasses),
      missesByReason: nonZero(this.misses),
      rejectedCandidatesByReason: nonZero(this.rejects),
      storeSkipsByReason: nonZero(this.storeSkips),
      errorsByStage: nonZero(this.errors),
      invalidations: { ...this.invalidations },
      similarity: {
        hitAverage: hits > 0 ? Math.round((this.hitSimilaritySum / hits) * 10_000) / 10_000 : 0,
        hitMinimum:
          this.hitSimilarityMin === null ? null : Math.round(this.hitSimilarityMin * 10_000) / 10_000,
        bestCandidateHistogram: Object.fromEntries(this.histogram) as Record<SimilarityBucket, number>,
      },
      latency,
      savings: {
        basis: 'estimated_from_original_generation_usage',
        actualProviderBilling: 'not_available',
        geminiCallsAvoided: this.savings.geminiCallsAvoided,
        hitsWithUsageData: this.savings.hitsWithUsageData,
        estimatedInputTokensSaved: this.savings.inputTokens,
        estimatedOutputTokensSaved: this.savings.outputTokens,
        estimatedThinkingTokensSaved: this.savings.thinkingTokens,
        estimatedCachedTokensSaved: this.savings.cachedTokens,
        estimatedCostUsdSaved: Math.round(this.savings.costUsd * 1_000_000) / 1_000_000,
        cacheOnlyEmbeddingCalls: this.savings.cacheOnlyEmbeddingCalls,
        cacheOnlyEmbeddingInputTokens: this.savings.cacheOnlyEmbeddingInputTokens,
      },
    };
  }

  private feature(name: string): FeatureCounters | undefined {
    if (!(SEMANTIC_CACHE_FEATURES as readonly string[]).includes(name)) return undefined;
    let series = this.features.get(name);
    if (!series) {
      series = { lookups: 0, hits: 0, misses: 0, stores: 0 };
      this.features.set(name, series);
    }
    return series;
  }

  private bump(map: Map<string, number>, key: string): void {
    // Only pre-seeded (closed-set) labels are counted.
    if (map.has(key)) map.set(key, (map.get(key) ?? 0) + 1);
  }

  private freshLatency(): Record<SemanticCacheLatencyStage, LatencyWindow> {
    return {
      lookup: new LatencyWindow(),
      embedding: new LatencyWindow(),
      vector_search: new LatencyWindow(),
      redis_read: new LatencyWindow(),
      redis_write: new LatencyWindow(),
      store: new LatencyWindow(),
    };
  }

  private freshSavings() {
    return {
      geminiCallsAvoided: 0,
      hitsWithUsageData: 0,
      inputTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      cachedTokens: 0,
      costUsd: 0,
      cacheOnlyEmbeddingCalls: 0,
      cacheOnlyEmbeddingInputTokens: 0,
    };
  }
}
