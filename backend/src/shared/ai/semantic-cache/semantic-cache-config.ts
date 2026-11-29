import { z } from 'zod';

/**
 * Semantic response cache settings (`AI_SEMANTIC_CACHE_*`). Off by default: turning it on is a product decision
 * (a cached answer is reused for a question that was worded differently), so it is never enabled implicitly.
 */
export interface SemanticCacheConfig {
  enabled: boolean;
  /**
   * Minimum cosine similarity between the new question and a cached question for the cached answer to be reused.
   * Deliberately high: embeddings place "how much protein to LOSE weight" and "...to GAIN weight" close together,
   * and a false hit (a confident answer to a different question) is worse than a miss (one normal model call).
   */
  similarityThreshold: number;
  /** Nearest cached questions examined per lookup (the best one that passes validation wins). */
  topK: number;
  /** Lifetime of a cached answer, in Redis (PX) and in PostgreSQL (`expires_at`). */
  ttlSeconds: number;
  /** Answers larger than this (serialized JSON, bytes) are not cached. */
  maxResponseBytes: number;
  /** Oldest entries beyond this are evicted when a member stores a new one, which bounds every lookup scan. */
  maxEntriesPerUser: number;
  /**
   * The embedding model the cache expects the AI backend to report. A different reported model means the vector
   * space changed: the cache is bypassed rather than comparing vectors from two spaces.
   */
  embeddingModel: string;
  /**
   * Operator-controlled answer version. Bump it whenever the coach prompt, the response format or the model's
   * behaviour changes on purpose: every entry stored under another version stops matching at once.
   */
  promptVersion: string;
  /** Share of members (0-100, stable per member) for whom the cache is active. */
  rolloutPercent: number;
  /** Upper bound for one lookup (vector search + Redis read). Slower lookups are abandoned and the model is called. */
  lookupTimeoutMs: number;
}

const bool = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');
const integer = (fallback: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

const LABEL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

const schema = z.object({
  AI_SEMANTIC_CACHE_ENABLED: bool,
  // Below 0.85 too many different questions qualify as "the same"; 1.0 would be an exact-vector cache.
  AI_SEMANTIC_CACHE_SIMILARITY_THRESHOLD: z.coerce.number().min(0.85).max(0.9999).default(0.95),
  AI_SEMANTIC_CACHE_TOP_K: integer(3, 1, 10),
  AI_SEMANTIC_CACHE_TTL_SECONDS: integer(3_600, 60, 86_400),
  AI_SEMANTIC_CACHE_MAX_RESPONSE_BYTES: integer(16_384, 1_024, 131_072),
  AI_SEMANTIC_CACHE_MAX_ENTRIES_PER_USER: integer(200, 10, 2_000),
  AI_SEMANTIC_CACHE_EMBEDDING_MODEL: z.string().trim().regex(LABEL).default('gemini-embedding-001'),
  AI_SEMANTIC_CACHE_PROMPT_VERSION: z.string().trim().regex(LABEL).default('coach-v1'),
  AI_SEMANTIC_CACHE_ROLLOUT_PERCENT: integer(100, 0, 100),
  AI_SEMANTIC_CACHE_LOOKUP_TIMEOUT_MS: integer(250, 20, 2_000),
});

/**
 * Reads the `AI_SEMANTIC_CACHE_*` variables. Issues name the variable and the rule, never a value.
 * Cached answers live in Redis, so enabling the cache without `REDIS_URL` is a configuration error rather than a
 * silent no-op.
 */
export function parseSemanticCacheConfig(
  env: Record<string, string | undefined>,
  options: { redisConfigured: boolean },
): { config: SemanticCacheConfig; issues: string[] } {
  const result = schema.safeParse(env);
  if (!result.success) {
    return {
      config: DISABLED_SEMANTIC_CACHE,
      issues: result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
    };
  }
  const parsed = result.data;
  const issues: string[] = [];
  if (parsed.AI_SEMANTIC_CACHE_ENABLED && !options.redisConfigured) {
    issues.push('AI_SEMANTIC_CACHE_ENABLED: requires REDIS_URL (cached answers are stored in Redis)');
  }
  return {
    config: {
      enabled: parsed.AI_SEMANTIC_CACHE_ENABLED,
      similarityThreshold: parsed.AI_SEMANTIC_CACHE_SIMILARITY_THRESHOLD,
      topK: parsed.AI_SEMANTIC_CACHE_TOP_K,
      ttlSeconds: parsed.AI_SEMANTIC_CACHE_TTL_SECONDS,
      maxResponseBytes: parsed.AI_SEMANTIC_CACHE_MAX_RESPONSE_BYTES,
      maxEntriesPerUser: parsed.AI_SEMANTIC_CACHE_MAX_ENTRIES_PER_USER,
      embeddingModel: parsed.AI_SEMANTIC_CACHE_EMBEDDING_MODEL,
      promptVersion: parsed.AI_SEMANTIC_CACHE_PROMPT_VERSION,
      rolloutPercent: parsed.AI_SEMANTIC_CACHE_ROLLOUT_PERCENT,
      lookupTimeoutMs: parsed.AI_SEMANTIC_CACHE_LOOKUP_TIMEOUT_MS,
    },
    issues,
  };
}

/** Safe defaults with the cache switched off (used by tests and when the variables are absent). */
export const DISABLED_SEMANTIC_CACHE: SemanticCacheConfig = {
  enabled: false,
  similarityThreshold: 0.95,
  topK: 3,
  ttlSeconds: 3_600,
  maxResponseBytes: 16_384,
  maxEntriesPerUser: 200,
  embeddingModel: 'gemini-embedding-001',
  promptVersion: 'coach-v1',
  rolloutPercent: 100,
  lookupTimeoutMs: 250,
};
