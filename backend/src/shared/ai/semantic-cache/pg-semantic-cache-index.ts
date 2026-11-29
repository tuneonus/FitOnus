import type { Database } from '../../../database/transaction.js';
import { formatVector } from '../vector.js';
import type {
  SemanticCacheCandidate,
  SemanticCacheFeature,
  SemanticCacheIndex,
  SemanticCacheIndexEntry,
} from './semantic-cache.types.js';

/** Must match `vector(768)` in migration 0034 and the dimension the knowledge base embeds with. */
export const SEMANTIC_CACHE_DIMENSIONS = 768;

interface CandidateRow {
  id: string;
  similarity: string | number;
  created_at: Date;
  expires_at: Date;
}

/**
 * pgvector-backed index of cached questions (migration 0034).
 *
 * Similarity is cosine: `1 - (embedding <=> query)`, where `<=>` is pgvector's cosine-distance operator. Every query
 * is scoped to one member AND one partition before any distance is computed, so one member's rows are never even
 * candidates for another member's question.
 */
export class PgSemanticCacheIndex implements SemanticCacheIndex {
  constructor(private readonly db: Database) {}

  async findNearest(query: {
    userId: string;
    feature: SemanticCacheFeature;
    partitionKey: string;
    embeddingSpace: string;
    vector: readonly number[];
    limit: number;
  }): Promise<SemanticCacheCandidate[]> {
    const res = await this.db.query<CandidateRow>(
      `SELECT id,
              (1 - (embedding <=> $1::vector)) AS similarity,
              created_at,
              expires_at
         FROM ai_semantic_cache_entries
        WHERE user_id = $2
          AND feature = $3
          AND partition_key = $4
          AND embedding_space = $5
          AND expires_at > now()
        ORDER BY embedding <=> $1::vector ASC, created_at DESC
        LIMIT $6`,
      [
        formatVector(query.vector, SEMANTIC_CACHE_DIMENSIONS),
        query.userId,
        query.feature,
        query.partitionKey,
        query.embeddingSpace,
        Math.max(1, Math.min(query.limit, 25)),
      ],
    );
    return res.rows.map((row) => ({
      id: row.id,
      similarity: Number(row.similarity),
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    }));
  }

  async insert(
    entry: SemanticCacheIndexEntry,
    options: { maxEntriesPerUser: number; duplicateDistance: number },
  ): Promise<{ inserted: boolean; removedIds: string[] }> {
    const vector = formatVector(entry.vector, SEMANTIC_CACHE_DIMENSIONS);
    return this.db.transaction(async () => {
      // Skips the insert when a practically identical question is already cached in the same scope (e.g. two
      // concurrent identical requests that both missed). Not a lock: two truly simultaneous inserts can both land,
      // which only costs one redundant row.
      const inserted = await this.db.query<{ id: string }>(
        `INSERT INTO ai_semantic_cache_entries
           (id, user_id, feature, partition_key, embedding_space, embedding, expires_at)
         -- Explicit casts: each parameter appears in the SELECT list and in the WHERE clause, and PostgreSQL must
         -- deduce one type for it.
         SELECT $1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::vector,
                now() + make_interval(secs => $7::double precision)
          WHERE NOT EXISTS (
            SELECT 1
              FROM ai_semantic_cache_entries e
             WHERE e.user_id = $2::uuid
               AND e.feature = $3::text
               AND e.partition_key = $4::text
               AND e.embedding_space = $5::text
               AND e.expires_at > now()
               AND (e.embedding <=> $6::vector) <= $8::double precision
          )
         RETURNING id`,
        [
          entry.id,
          entry.userId,
          entry.feature,
          entry.partitionKey,
          entry.embeddingSpace,
          vector,
          entry.ttlSeconds,
          options.duplicateDistance,
        ],
      );

      // Same transaction, so this DELETE sees the row just inserted: the member keeps at most N live entries.
      const removed = await this.db.query<{ id: string }>(
        `DELETE FROM ai_semantic_cache_entries
          WHERE user_id = $1
            AND (
              expires_at <= now()
              OR id IN (
                SELECT id
                  FROM ai_semantic_cache_entries
                 WHERE user_id = $1
                   AND expires_at > now()
                 ORDER BY created_at DESC, id DESC
                OFFSET $2
              )
            )
          RETURNING id`,
        [entry.userId, Math.max(1, options.maxEntriesPerUser)],
      );
      return { inserted: inserted.rows.length > 0, removedIds: removed.rows.map((r) => r.id) };
    });
  }

  async deleteByIds(ids: readonly string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const res = await this.db.query(`DELETE FROM ai_semantic_cache_entries WHERE id = ANY($1::uuid[])`, [
      [...ids],
    ]);
    return res.rowCount ?? 0;
  }

  async deleteForUser(userId: string): Promise<string[]> {
    const res = await this.db.query<{ id: string }>(
      `DELETE FROM ai_semantic_cache_entries WHERE user_id = $1 RETURNING id`,
      [userId],
    );
    return res.rows.map((r) => r.id);
  }

  async deleteForFeatures(features: readonly SemanticCacheFeature[]): Promise<string[]> {
    if (features.length === 0) return [];
    const res = await this.db.query<{ id: string }>(
      `DELETE FROM ai_semantic_cache_entries WHERE feature = ANY($1::text[]) RETURNING id`,
      [[...features]],
    );
    return res.rows.map((r) => r.id);
  }

  async pruneExpired(limit: number): Promise<string[]> {
    const res = await this.db.query<{ id: string }>(
      `DELETE FROM ai_semantic_cache_entries
        WHERE id IN (
          SELECT id FROM ai_semantic_cache_entries
           WHERE expires_at <= now()
           ORDER BY expires_at
           LIMIT $1
        )
        RETURNING id`,
      [Math.max(1, limit)],
    );
    return res.rows.map((r) => r.id);
  }
}
