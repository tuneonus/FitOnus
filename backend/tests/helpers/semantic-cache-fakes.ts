import { cosineSimilarity } from '../../src/shared/ai/vector.js';
import type { QueryEmbedding } from '../../src/shared/ai/query-embedding.js';
import type {
  SemanticCacheCandidate,
  SemanticCacheFeature,
  SemanticCacheIndex,
  SemanticCacheIndexEntry,
} from '../../src/shared/ai/semantic-cache/semantic-cache.types.js';

export const DIMS = 768;

/** Deterministic PRNG (mulberry32), so every test vector is reproducible. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const normalize = (v: number[]): number[] => {
  const norm = Math.sqrt(v.reduce((acc, x) => acc + x * x, 0));
  return v.map((x) => x / norm);
};

/** A random unit vector (768-d) for a seed. */
export function unitVector(seed: number): number[] {
  const next = rng(seed);
  return normalize(Array.from({ length: DIMS }, () => next() * 2 - 1));
}

/**
 * A unit vector whose cosine similarity with `base` is exactly `similarity` (up to float rounding):
 * v = s * base + sqrt(1 - s^2) * u, where u is a unit vector orthogonal to base (Gram-Schmidt).
 */
export function vectorWithSimilarity(base: readonly number[], similarity: number, seed: number): number[] {
  const random = unitVector(seed);
  const dot = random.reduce((acc, x, i) => acc + x * (base[i] ?? 0), 0);
  const orthogonal = normalize(random.map((x, i) => x - dot * (base[i] ?? 0)));
  const rest = Math.sqrt(Math.max(0, 1 - similarity * similarity));
  return base.map((x, i) => similarity * x + rest * (orthogonal[i] ?? 0));
}

export function queryEmbedding(
  vector: readonly number[],
  overrides: Partial<QueryEmbedding> = {},
): QueryEmbedding {
  return {
    vector,
    model: 'gemini-embedding-001',
    taskType: 'RETRIEVAL_QUERY',
    dimensions: DIMS,
    inputTokens: 9,
    durationMs: 42,
    ...overrides,
  };
}

interface Row extends Omit<SemanticCacheIndexEntry, 'ttlSeconds'> {
  createdAt: number;
  expiresAt: number;
  seq: number;
}

/**
 * In-memory `SemanticCacheIndex` with the same contract as `PgSemanticCacheIndex`: exact cosine search inside one
 * member's partition, expiry by a controllable clock, near-duplicate skip and per-member cap. The SQL itself is
 * covered by tests/integration/repositories/pg-semantic-cache-index.test.ts (real PostgreSQL + pgvector).
 */
export class InMemorySemanticCacheIndex implements SemanticCacheIndex {
  readonly rows = new Map<string, Row>();
  clock = 1_700_000_000_000;
  /** When set, every call fails (simulates PostgreSQL/pgvector being unavailable). */
  failWith: Error | null = null;
  /** Artificial latency for findNearest, to exercise the lookup timeout. */
  searchDelayMs = 0;
  searches = 0;
  private seq = 0;

  advance(ms: number): void {
    this.clock += ms;
  }

  async findNearest(query: {
    userId: string;
    feature: SemanticCacheFeature;
    partitionKey: string;
    embeddingSpace: string;
    vector: readonly number[];
    limit: number;
  }): Promise<SemanticCacheCandidate[]> {
    this.searches += 1;
    if (this.failWith) throw this.failWith;
    if (this.searchDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.searchDelayMs));
    return [...this.rows.values()]
      .filter(
        (r) =>
          r.userId === query.userId &&
          r.feature === query.feature &&
          r.partitionKey === query.partitionKey &&
          r.embeddingSpace === query.embeddingSpace &&
          r.expiresAt > this.clock,
      )
      .map((r) => ({ row: r, similarity: cosineSimilarity(r.vector, query.vector) }))
      .sort((a, b) => b.similarity - a.similarity || b.row.seq - a.row.seq)
      .slice(0, query.limit)
      .map(({ row, similarity }) => ({
        id: row.id,
        similarity,
        createdAt: new Date(row.createdAt),
        expiresAt: new Date(row.expiresAt),
      }));
  }

  async insert(
    entry: SemanticCacheIndexEntry,
    options: { maxEntriesPerUser: number; duplicateDistance: number },
  ): Promise<{ inserted: boolean; removedIds: string[] }> {
    if (this.failWith) throw this.failWith;
    const duplicate = [...this.rows.values()].some(
      (r) =>
        r.userId === entry.userId &&
        r.feature === entry.feature &&
        r.partitionKey === entry.partitionKey &&
        r.embeddingSpace === entry.embeddingSpace &&
        r.expiresAt > this.clock &&
        1 - cosineSimilarity(r.vector, entry.vector) <= options.duplicateDistance,
    );
    if (!duplicate) {
      const { ttlSeconds, ...rest } = entry;
      this.rows.set(entry.id, {
        ...rest,
        createdAt: this.clock,
        expiresAt: this.clock + ttlSeconds * 1_000,
        seq: (this.seq += 1),
      });
    }
    const removedIds: string[] = [];
    const live = [...this.rows.values()]
      .filter((r) => r.userId === entry.userId)
      .sort((a, b) => b.seq - a.seq);
    live.forEach((row, index) => {
      if (row.expiresAt <= this.clock || index >= options.maxEntriesPerUser) {
        this.rows.delete(row.id);
        removedIds.push(row.id);
      }
    });
    return { inserted: !duplicate, removedIds };
  }

  async deleteByIds(ids: readonly string[]): Promise<number> {
    if (this.failWith) throw this.failWith;
    let removed = 0;
    for (const id of ids) if (this.rows.delete(id)) removed += 1;
    return removed;
  }

  async deleteForUser(userId: string): Promise<string[]> {
    if (this.failWith) throw this.failWith;
    return this.deleteWhere((r) => r.userId === userId);
  }

  async deleteForFeatures(features: readonly SemanticCacheFeature[]): Promise<string[]> {
    if (this.failWith) throw this.failWith;
    return this.deleteWhere((r) => features.includes(r.feature));
  }

  async pruneExpired(limit: number): Promise<string[]> {
    if (this.failWith) throw this.failWith;
    return this.deleteWhere((r) => r.expiresAt <= this.clock).slice(0, limit);
  }

  private deleteWhere(predicate: (row: Row) => boolean): string[] {
    const ids = [...this.rows.values()].filter(predicate).map((r) => r.id);
    for (const id of ids) this.rows.delete(id);
    return ids;
  }
}
