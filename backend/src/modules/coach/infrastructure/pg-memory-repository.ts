import type { Database } from '../../../database/transaction.js';
import { embeddingSpaceOf, type QueryEmbedding } from '../../../shared/ai/query-embedding.js';
import { formatVector } from '../../../shared/ai/vector.js';
import type {
  MemoryEmbedding,
  MemoryMissingEmbedding,
  MemoryPurgeResult,
  MemoryReference,
  MemoryRepository,
  SimilarMemory,
} from '../application/ports.js';
import type {
  MemoryCategory,
  MemoryItem,
  MemoryListResponse,
  MemoryStatus,
} from '../domain/coach-memory.types.js';
import { estimateTokens } from '../domain/history-budget.js';
import {
  DISMISSED_RETENTION_DAYS,
  MEMORY_EMBEDDING_DIMENSIONS,
  MEMORY_EMBEDDING_TASK_TYPE,
  MEMORY_RELEVANCE_MIN_SIMILARITY,
  MEMORY_SEMANTIC_SCORE_WEIGHT,
  SUPERSEDED_RETENTION_DAYS,
} from '../domain/memory-lifecycle.js';

const MEMORY_COLUMNS = `id, category, text, source, sensitive, status,
       confidence, source_message_id, source_conversation_id, expires_at, superseded_by_id,
       created_at, updated_at`;

/** Unexpired active memories and pending suggestions, or suggestions dismissed within the retention window. */
const REFERENCE_SCOPE = `(
         (status IN ('active', 'pending_approval') AND (expires_at IS NULL OR expires_at > now()))
         OR (status = 'dismissed' AND updated_at >= now() - make_interval(days => ${DISMISSED_RETENTION_DAYS}))
       )`;

interface MemoryRow {
  id: string;
  category: MemoryCategory;
  text: string;
  source: string;
  sensitive: boolean;
  status: MemoryStatus;
  confidence: string | number | null;
  source_message_id: string | null;
  source_conversation_id: string | null;
  expires_at: Date | null;
  superseded_by_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export class PgMemoryRepository implements MemoryRepository {
  constructor(private readonly db: Database) {}

  async listMemories(userId: string): Promise<MemoryListResponse> {
    const enabled = await this.isMemoryEnabled(userId);

    const res = await this.db.query<MemoryRow>(
      `SELECT ${MEMORY_COLUMNS}
       FROM coach_memories
       WHERE user_id = $1
         AND status IN ('active', 'pending_approval')
         AND (expires_at IS NULL OR expires_at > now())
       ORDER BY created_at DESC`,
      [userId],
    );

    const items: MemoryItem[] = [];
    const suggestions: MemoryItem[] = [];

    for (const r of res.rows) {
      const item = this.mapItem(r);
      if (r.status === 'active') {
        items.push(item);
      } else if (r.status === 'pending_approval') {
        suggestions.push(item);
      }
    }

    return {
      enabled,
      items,
      suggestions,
    };
  }

  async getMemory(userId: string, memoryId: string): Promise<MemoryItem | null> {
    const res = await this.db.query<MemoryRow>(
      `SELECT ${MEMORY_COLUMNS}
       FROM coach_memories
       WHERE id = $1 AND user_id = $2`,
      [memoryId, userId],
    );
    if (!res.rows[0]) return null;
    return this.mapItem(res.rows[0]);
  }

  async createMemory(
    userId: string,
    input: {
      category: MemoryCategory;
      text: string;
      source?: string;
      sensitive?: boolean;
      status?: MemoryStatus;
      confidence?: number;
      sourceMessageId?: string | null;
      sourceConversationId?: string | null;
      expiresAt?: string | null;
      embedding?: MemoryEmbedding | null;
      supersedesMemoryId?: string | null;
    },
  ): Promise<MemoryItem> {
    const isSensitive = Boolean(
      input.sensitive || input.category === 'injuries' || input.category === 'medical',
    );
    // Explicit manual input may pass status='active', but default safety for sensitive is pending_approval
    const status = input.status || (isSensitive ? 'pending_approval' : 'active');
    const confidence =
      typeof input.confidence === 'number' ? Math.max(0, Math.min(1, input.confidence)) : 1.0;

    const embedding = input.embedding ?? null;

    const insert = async (): Promise<MemoryItem> => {
      // supersedes_memory_id only ever points at one of this member's own memories.
      const res = await this.db.query<MemoryRow>(
        `INSERT INTO coach_memories (
           user_id, category, text, source, sensitive, status,
           confidence, source_message_id, source_conversation_id, expires_at,
           embedding, embedding_space, supersedes_memory_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::vector, $12,
                 (SELECT id FROM coach_memories WHERE id = $13::uuid AND user_id = $1))
         RETURNING ${MEMORY_COLUMNS}`,
        [
          userId,
          input.category,
          input.text.trim(),
          input.source?.trim() || 'Conversation',
          isSensitive,
          status,
          confidence,
          input.sourceMessageId || null,
          input.sourceConversationId || null,
          input.expiresAt ? new Date(input.expiresAt) : null,
          embedding ? formatVector(embedding.vector, MEMORY_EMBEDDING_DIMENSIONS) : null,
          embedding ? embedding.space : null,
          input.supersedesMemoryId || null,
        ],
      );
      const created = res.rows[0]!;

      // A newer suggestion replaces an older pending one at once (the member never approved the older fact).
      if (input.supersedesMemoryId) {
        await this.db.query(
          `UPDATE coach_memories
           SET status = 'superseded', superseded_by_id = $3, updated_at = now()
           WHERE id = $1::uuid AND user_id = $2 AND status = 'pending_approval'`,
          [input.supersedesMemoryId, userId, created.id],
        );
      }
      return this.mapItem(created);
    };
    // Only a superseding insert writes two rows; a plain insert needs no transaction.
    return input.supersedesMemoryId ? await this.db.transaction(insert) : await insert();
  }

  async updateMemory(
    userId: string,
    memoryId: string,
    changes: { text: string; sensitive: boolean; status: MemoryStatus },
  ): Promise<MemoryItem | null> {
    // In SET, `text` is the old value: the embedding is dropped only when the text really changed.
    const res = await this.db.query<MemoryRow>(
      `UPDATE coach_memories
       SET text = $3,
           sensitive = $4,
           status = $5,
           embedding = CASE WHEN text = $3 THEN embedding ELSE NULL END,
           embedding_space = CASE WHEN text = $3 THEN embedding_space ELSE NULL END,
           updated_at = now()
       WHERE id = $1 AND user_id = $2 AND status IN ('active', 'pending_approval')
       RETURNING ${MEMORY_COLUMNS}`,
      [memoryId, userId, changes.text.trim(), changes.sensitive, changes.status],
    );
    if (!res.rows[0]) return null;
    return this.mapItem(res.rows[0]);
  }

  async deleteMemory(userId: string, memoryId: string): Promise<boolean> {
    const res = await this.db.query(`DELETE FROM coach_memories WHERE id = $1 AND user_id = $2`, [
      memoryId,
      userId,
    ]);
    return (res.rowCount ?? 0) > 0;
  }

  async approveSuggestion(
    userId: string,
    memoryId: string,
    expiresAt: Date | null,
  ): Promise<MemoryItem | null> {
    return await this.db.transaction(async () => {
      const res = await this.db.query<MemoryRow & { supersedes_memory_id: string | null }>(
        `UPDATE coach_memories
         SET status = 'active', expires_at = $3, updated_at = now()
         WHERE id = $1 AND user_id = $2
           AND status = 'pending_approval'
           AND (expires_at IS NULL OR expires_at > now())
         RETURNING ${MEMORY_COLUMNS}, supersedes_memory_id`,
        [memoryId, userId, expiresAt],
      );
      const approved = res.rows[0];
      if (!approved) return null;

      if (approved.supersedes_memory_id) {
        await this.db.query(
          `UPDATE coach_memories
           SET status = 'superseded', superseded_by_id = $3, updated_at = now()
           WHERE id = $1 AND user_id = $2 AND status = 'active'`,
          [approved.supersedes_memory_id, userId, approved.id],
        );
      }
      return this.mapItem(approved);
    });
  }

  async dismissSuggestion(userId: string, memoryId: string): Promise<boolean> {
    const res = await this.db.query(
      `UPDATE coach_memories
       SET status = 'dismissed', updated_at = now()
       WHERE id = $1 AND user_id = $2 AND status = 'pending_approval'`,
      [memoryId, userId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async clearAll(userId: string): Promise<void> {
    await this.db.query(`DELETE FROM coach_memories WHERE user_id = $1`, [userId]);
    // Also cancel all pending jobs upon clearAll
    await this.db.query(
      `UPDATE ai_memory_extraction_jobs
       SET status = 'cancelled', updated_at = now()
       WHERE user_id = $1 AND status IN ('pending', 'processing', 'failed')`,
      [userId],
    );
  }

  async isMemoryEnabled(userId: string): Promise<boolean> {
    const res = await this.db.query<{
      ai_memory_enabled: boolean | null;
      ai_memory_consented_at: Date | null;
    }>(`SELECT ai_memory_enabled, ai_memory_consented_at FROM user_settings WHERE user_id = $1`, [userId]);
    const row = res.rows[0];
    if (!row) return false;
    // Strict opt-in: MUST have explicit ai_memory_enabled === true AND non-null consent timestamp
    return Boolean(row.ai_memory_enabled === true && row.ai_memory_consented_at);
  }

  async setMemoryEnabled(userId: string, enabled: boolean): Promise<void> {
    if (enabled) {
      await this.db.query(
        `INSERT INTO user_settings (user_id, ai_memory_enabled, ai_memory_consented_at)
         VALUES ($1, true, now())
         ON CONFLICT (user_id) DO UPDATE
         SET ai_memory_enabled = true,
             ai_memory_consented_at = COALESCE(user_settings.ai_memory_consented_at, now()),
             updated_at = now()`,
        [userId],
      );
    } else {
      await this.db.query(
        `INSERT INTO user_settings (user_id, ai_memory_enabled)
         VALUES ($1, false)
         ON CONFLICT (user_id) DO UPDATE
         SET ai_memory_enabled = false,
             updated_at = now()`,
        [userId],
      );
      // Consent withdrawal drops every stored embedding (derived from memory text). The backfill only re-embeds
      // members with memory enabled, so they come back only after consent is given again.
      await this.db.query(
        `UPDATE coach_memories
         SET embedding = NULL, embedding_space = NULL
         WHERE user_id = $1 AND (embedding IS NOT NULL OR embedding_space IS NOT NULL)`,
        [userId],
      );
      // Immediately cancel all active/pending extraction jobs upon consent revocation
      await this.db.query(
        `UPDATE ai_memory_extraction_jobs
         SET status = 'cancelled', updated_at = now()
         WHERE user_id = $1 AND status IN ('pending', 'processing', 'failed')`,
        [userId],
      );
    }
  }

  async getDedupReferences(userId: string): Promise<MemoryReference[]> {
    const res = await this.db.query<MemoryReference>(
      `SELECT id, category, text, status
       FROM coach_memories
       WHERE user_id = $1 AND ${REFERENCE_SCOPE}
       ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'pending_approval' THEN 1 ELSE 2 END,
                updated_at DESC
       LIMIT 500`,
      [userId],
    );
    return res.rows;
  }

  async findSimilarMemories(
    userId: string,
    embedding: MemoryEmbedding,
    options: { minSimilarity: number; excludeIds?: readonly string[]; limit?: number },
  ): Promise<SimilarMemory[]> {
    const res = await this.db.query<SimilarMemory>(
      `SELECT id, status, (1 - (embedding <=> $2::vector)) AS similarity
       FROM coach_memories
       WHERE user_id = $1
         AND embedding IS NOT NULL
         AND embedding_space = $3
         AND ${REFERENCE_SCOPE}
         AND NOT (id = ANY($4::uuid[]))
         AND (1 - (embedding <=> $2::vector)) >= $5
       ORDER BY embedding <=> $2::vector ASC
       LIMIT $6`,
      [
        userId,
        formatVector(embedding.vector, MEMORY_EMBEDDING_DIMENSIONS),
        embedding.space,
        [...(options.excludeIds ?? [])],
        options.minSimilarity,
        options.limit ?? 1,
      ],
    );
    return res.rows.map((r) => ({ id: r.id, status: r.status, similarity: Number(r.similarity) }));
  }

  async listMemoriesMissingEmbedding(limit: number): Promise<MemoryMissingEmbedding[]> {
    const res = await this.db.query<{ id: string; user_id: string; text: string }>(
      `SELECT m.id, m.user_id, m.text
       FROM coach_memories m
       JOIN user_settings s ON s.user_id = m.user_id
       WHERE m.embedding IS NULL
         AND m.status IN ('active', 'pending_approval')
         AND (m.expires_at IS NULL OR m.expires_at > now())
         AND s.ai_memory_enabled = true
         AND s.ai_memory_consented_at IS NOT NULL
       ORDER BY m.updated_at ASC
       LIMIT $1`,
      [limit],
    );
    return res.rows.map((r) => ({ id: r.id, userId: r.user_id, text: r.text }));
  }

  async saveMemoryEmbedding(
    userId: string,
    memoryId: string,
    expectedText: string,
    embedding: MemoryEmbedding,
  ): Promise<boolean> {
    // updated_at is left alone: embedding is not a change the member made (and retention is measured from it).
    const res = await this.db.query(
      `UPDATE coach_memories
       SET embedding = $4::vector, embedding_space = $5
       WHERE id = $1 AND user_id = $2 AND text = $3 AND embedding IS NULL`,
      [
        memoryId,
        userId,
        expectedText,
        formatVector(embedding.vector, MEMORY_EMBEDDING_DIMENSIONS),
        embedding.space,
      ],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async purgeExpiredMemories(limit = 500): Promise<MemoryPurgeResult> {
    const res = await this.db.query<{ user_id: string; status: MemoryStatus }>(
      `WITH doomed AS (
         SELECT id
         FROM coach_memories
         WHERE (status IN ('active', 'pending_approval') AND expires_at IS NOT NULL AND expires_at <= now())
            OR (status = 'dismissed' AND updated_at < now() - make_interval(days => $1))
            OR (status = 'superseded' AND updated_at < now() - make_interval(days => $2))
         LIMIT $3
         FOR UPDATE SKIP LOCKED
       )
       DELETE FROM coach_memories m
       USING doomed
       WHERE m.id = doomed.id
       RETURNING m.user_id, m.status`,
      [DISMISSED_RETENTION_DAYS, SUPERSEDED_RETENTION_DAYS, limit],
    );
    const users = new Set<string>();
    for (const row of res.rows) {
      if (row.status === 'active') users.add(row.user_id);
    }
    return { deleted: res.rowCount ?? res.rows.length, usersWithExpiredActiveMemories: [...users] };
  }

  async getActiveMemoriesForContext(
    userId: string,
    queryText?: string,
    maxTokens = 300,
    queryEmbedding?: QueryEmbedding | null,
  ): Promise<string[]> {
    const enabled = await this.isMemoryEnabled(userId);
    if (!enabled) return [];

    // Memories are documents, the message is a query: compare them only when both came from the same model/size.
    const memorySpace = queryEmbedding
      ? embeddingSpaceOf({
          model: queryEmbedding.model,
          taskType: MEMORY_EMBEDDING_TASK_TYPE,
          dimensions: queryEmbedding.dimensions,
        })
      : null;
    const queryVector =
      queryEmbedding && queryEmbedding.dimensions === MEMORY_EMBEDDING_DIMENSIONS
        ? formatVector(queryEmbedding.vector, MEMORY_EMBEDDING_DIMENSIONS)
        : null;

    const res = await this.db.query<{
      category: MemoryCategory;
      text: string;
      updated_at: Date;
      similarity: number | null;
    }>(
      `SELECT category, text, updated_at,
              CASE WHEN $3::vector IS NOT NULL AND embedding IS NOT NULL AND embedding_space = $2
                   THEN 1 - (embedding <=> $3::vector) END AS similarity
       FROM coach_memories
       WHERE user_id = $1
         AND status = 'active'
         AND (expires_at IS NULL OR expires_at > now())
       ORDER BY updated_at DESC
       LIMIT 100`,
      [userId, queryVector ? memorySpace : null, queryVector],
    );

    if (res.rows.length === 0) return [];

    // Relevance scoring if queryText provided
    let sortedRows = res.rows;
    if (queryText && queryText.trim().length > 0) {
      const qLower = queryText.toLowerCase();
      const terms = qLower.split(/\s+/).filter((t) => t.length > 2);

      const scored = res.rows.map((row) => {
        let score = 0;
        const textLower = row.text.toLowerCase();

        // Safety prioritization: Injury memories are pinned/boosted for movement queries (English, Tamil, Tanglish)
        const isWorkoutQuery =
          /(workout|exercise|squat|bench|deadlift|press|run|cardio|lift|pain|injury|shoulder|knee|back|leg|chest|arm|வலி|காயம்|தோள்பட்டை|முட்டி|முழங்கால்|இடுப்பு|முதுகு|சுளுக்கு|மார்பு|vali|valikuthu|kaayam|tholpattai|mutti|iduppu|mudhugu|soreness)/i.test(
            qLower,
          );
        const isNutritionQuery =
          /(food|eat|diet|protein|calorie|carb|fat|meal|snack|supplement|allergy|fasting|water|hydration|உணவு|சாப்பாடு|தண்ணீர்|முட்டை|பால்|புரதம்|saapadu|unavu|thanni|muttai|saapdalama|diet)/i.test(
            qLower,
          );

        const safetyPinned = isWorkoutQuery && (row.category === 'injuries' || row.category === 'medical');
        if (safetyPinned) {
          score += 10;
        }
        if (isWorkoutQuery && row.category === 'workout') {
          score += 5;
        }
        if (isNutritionQuery && (row.category === 'food' || row.category === 'supplements')) {
          score += 6;
        }

        // Keyword overlap
        for (const term of terms) {
          if (textLower.includes(term)) {
            score += 2;
          }
        }

        // Meaning overlap (hybrid retrieval): related wording without shared keywords, in any language
        const similarity = row.similarity === null ? null : Number(row.similarity);
        if (similarity !== null && similarity >= MEMORY_RELEVANCE_MIN_SIMILARITY) {
          score += similarity * MEMORY_SEMANTIC_SCORE_WEIGHT;
        }

        return { row, score, safetyPinned };
      });

      // Safety memories stay first for movement questions; similarity/keywords only order within each tier.
      scored.sort((a, b) => Number(b.safetyPinned) - Number(a.safetyPinned) || b.score - a.score);
      sortedRows = scored.map((s) => s.row);
    }

    // Token-budget capping (max 5 items, maxTokens budget)
    const result: string[] = [];
    let accumulatedTokens = 0;

    for (const r of sortedRows) {
      const cleanText = r.text
        .replace(/[\r\n\t]+/g, ' ')
        // eslint-disable-next-line no-control-regex
        .replace(/[\x00-\x1F\x7F]/g, '')
        .trim();
      const formatted = `[${r.category.toUpperCase()}]: ${cleanText}`;
      const tokens = estimateTokens(formatted);

      if (result.length > 0 && accumulatedTokens + tokens > maxTokens) {
        break;
      }

      result.push(formatted);
      accumulatedTokens += tokens;

      if (result.length >= 5) {
        break;
      }
    }

    return result;
  }

  private mapItem(row: MemoryRow): MemoryItem {
    return {
      id: row.id,
      category: row.category,
      text: row.text,
      source: row.source,
      sensitive: row.sensitive,
      status: row.status,
      confidence: row.confidence !== null ? Number(row.confidence) : undefined,
      sourceMessageId: row.source_message_id,
      sourceConversationId: row.source_conversation_id,
      expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
      supersededById: row.superseded_by_id,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}
