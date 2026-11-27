import { describe, expect, it } from 'vitest';
import {
  DISABLED_SEMANTIC_CACHE,
  parseSemanticCacheConfig,
} from '../../../../src/shared/ai/semantic-cache/semantic-cache-config.js';

describe('parseSemanticCacheConfig', () => {
  it('defaults to disabled with conservative settings', () => {
    expect(parseSemanticCacheConfig({}, { redisConfigured: false })).toEqual({
      config: DISABLED_SEMANTIC_CACHE,
      issues: [],
    });
    expect(DISABLED_SEMANTIC_CACHE).toMatchObject({ enabled: false, similarityThreshold: 0.95, topK: 3 });
  });

  it('reads every variable', () => {
    const { config, issues } = parseSemanticCacheConfig(
      {
        AI_SEMANTIC_CACHE_ENABLED: 'true',
        AI_SEMANTIC_CACHE_SIMILARITY_THRESHOLD: '0.97',
        AI_SEMANTIC_CACHE_TOP_K: '5',
        AI_SEMANTIC_CACHE_TTL_SECONDS: '1800',
        AI_SEMANTIC_CACHE_MAX_RESPONSE_BYTES: '8192',
        AI_SEMANTIC_CACHE_MAX_ENTRIES_PER_USER: '50',
        AI_SEMANTIC_CACHE_EMBEDDING_MODEL: 'gemini-embedding-001',
        AI_SEMANTIC_CACHE_PROMPT_VERSION: 'coach-v2',
        AI_SEMANTIC_CACHE_ROLLOUT_PERCENT: '10',
        AI_SEMANTIC_CACHE_LOOKUP_TIMEOUT_MS: '300',
      },
      { redisConfigured: true },
    );
    expect(issues).toEqual([]);
    expect(config).toEqual({
      enabled: true,
      similarityThreshold: 0.97,
      topK: 5,
      ttlSeconds: 1800,
      maxResponseBytes: 8192,
      maxEntriesPerUser: 50,
      embeddingModel: 'gemini-embedding-001',
      promptVersion: 'coach-v2',
      rolloutPercent: 10,
      lookupTimeoutMs: 300,
    });
  });

  it('refuses to enable the cache without Redis', () => {
    const { issues } = parseSemanticCacheConfig(
      { AI_SEMANTIC_CACHE_ENABLED: 'true' },
      { redisConfigured: false },
    );
    expect(issues).toEqual([
      'AI_SEMANTIC_CACHE_ENABLED: requires REDIS_URL (cached answers are stored in Redis)',
    ]);
  });

  it.each([
    ['AI_SEMANTIC_CACHE_SIMILARITY_THRESHOLD', '0.7'],
    ['AI_SEMANTIC_CACHE_SIMILARITY_THRESHOLD', '1'],
    ['AI_SEMANTIC_CACHE_TOP_K', '0'],
    ['AI_SEMANTIC_CACHE_TTL_SECONDS', '10'],
    ['AI_SEMANTIC_CACHE_ROLLOUT_PERCENT', '101'],
    ['AI_SEMANTIC_CACHE_PROMPT_VERSION', 'has spaces'],
    ['AI_SEMANTIC_CACHE_ENABLED', 'yes'],
  ])('rejects %s=%s and stays disabled', (key, value) => {
    const { config, issues } = parseSemanticCacheConfig({ [key]: value }, { redisConfigured: true });
    expect(issues.length).toBeGreaterThan(0);
    expect(issues[0]).toContain(key);
    expect(config.enabled).toBe(false);
  });
});
