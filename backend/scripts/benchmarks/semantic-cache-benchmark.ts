/**
 * Semantic cache benchmark (AI Engineering Phase 03, Step 10). Reproducible: fixed seed, fixed workload.
 *
 *   Offline (default): real PostgreSQL + pgvector and real Redis, synthetic embeddings, NO Gemini calls.
 *     Measures the cache's own latency (hit path, miss overhead, vector search, Redis read/write, index insert).
 *     Normal-request latency, embedding latency and token/cost savings are reported as NOT MEASURED.
 *
 *   Live (--live --confirm-live): additionally calls the Python AI backend for real embeddings and real coach
 *     replies (Gemini, billed to the configured key), so A (normal request), B (hit) and C (miss) are all measured
 *     end to end. Capped by --max-gemini-calls. Never run against production.
 *
 * Usage (local throwaway servers only; remote hosts are refused, and no .env file is read):
 *   node --import tsx scripts/benchmarks/semantic-cache-benchmark.ts \
 *     --admin-url=postgres://postgres@127.0.0.1:54329/postgres --redis-url=redis://127.0.0.1:63799 [--out=report.json]
 *   live: add --live --confirm-live --ai-url=http://127.0.0.1:8000 (AI_BACKEND_SERVICE_SECRET from the environment)
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import pg from 'pg';
import { runMigrations } from '../../src/database/migration-runner.js';
import { createPool } from '../../src/database/pool.js';
import { quoteIdentifier } from '../../src/database/sql.js';
import { Database } from '../../src/database/transaction.js';
import { coachExactMatchMaterial } from '../../src/modules/coach/domain/semantic-cache-policy.js';
import type { UserFitnessContext } from '../../src/modules/coach/domain/coach.types.js';
import { PythonCoachChatService } from '../../src/modules/coach/infrastructure/python-coach-chat-service.js';
import { currentAiRequestContext, runWithAiRequestContext } from '../../src/shared/ai/ai-usage.js';
import { PythonAiClient } from '../../src/shared/ai/python-ai-client.js';
import type { QueryEmbedding } from '../../src/shared/ai/query-embedding.js';
import { DISABLED_SEMANTIC_CACHE } from '../../src/shared/ai/semantic-cache/semantic-cache-config.js';
import { SemanticCacheMetrics } from '../../src/shared/ai/semantic-cache/semantic-cache-metrics.js';
import { PgSemanticCacheIndex } from '../../src/shared/ai/semantic-cache/pg-semantic-cache-index.js';
import {
  RedisSemanticCacheStore,
  SemanticCacheCipher,
} from '../../src/shared/ai/semantic-cache/redis-semantic-cache-store.js';
import { SemanticResponseCache } from '../../src/shared/ai/semantic-cache/semantic-response-cache.js';
import type {
  CachedGenerationUsage,
  SemanticCacheIndex,
  SemanticCachePayloadStore,
} from '../../src/shared/ai/semantic-cache/semantic-cache.types.js';
import { computePercentile } from '../../src/shared/metrics/latency-window.js';
import { parseRedisConfig } from '../../src/shared/redis/redis-config.js';
import { RedisConnection } from '../../src/shared/redis/redis-connection.js';
import { RedisKeyspace } from '../../src/shared/redis/redis-keyspace.js';
import { HmacKeyedHasher } from '../../src/shared/security/hmac-keyed-hasher.js';

const SEED = 2026;
const DIMS = 768;
const LOCAL = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const BENCH_SECRET = 'benchmark-only-hmac-secret-not-used-anywhere-else';

const arg = (name: string): string | undefined =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const flag = (name: string): boolean => process.argv.includes(`--${name}`);

function requireLocal(url: string, label: string): void {
  const host = new URL(url).hostname;
  if (!LOCAL.has(host)) throw new Error(`${label} must point at a local server (got "${host}"); refusing.`);
}

// --- deterministic vectors ------------------------------------------------------------------------------------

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
const normalize = (v: number[]) => {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return v.map((x) => x / n);
};
const unitVector = (seed: number) => {
  const next = rng(seed);
  return normalize(Array.from({ length: DIMS }, () => next() * 2 - 1));
};
function withSimilarity(base: readonly number[], similarity: number, seed: number): number[] {
  const r = unitVector(seed);
  const dot = r.reduce((s, x, i) => s + x * (base[i] ?? 0), 0);
  const orth = normalize(r.map((x, i) => x - dot * (base[i] ?? 0)));
  const rest = Math.sqrt(1 - similarity * similarity);
  return base.map((x, i) => similarity * x + rest * (orth[i] ?? 0));
}

// --- timing decorators (every sample kept, so percentiles cover the whole run) --------------------------------

const samples = {
  normal: [] as number[],
  hit: [] as number[],
  hitLookup: [] as number[],
  miss: [] as number[],
  missOverhead: [] as number[],
  embedding: [] as number[],
  generation: [] as number[],
  vectorSearch: [] as number[],
  redisRead: [] as number[],
  redisWrite: [] as number[],
  indexInsert: [] as number[],
};
async function timed<T>(bucket: number[], work: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    return await work();
  } finally {
    bucket.push(performance.now() - start);
  }
}
const timedIndex = (inner: SemanticCacheIndex): SemanticCacheIndex => ({
  findNearest: (q) => timed(samples.vectorSearch, () => inner.findNearest(q)),
  insert: (e, o) => timed(samples.indexInsert, () => inner.insert(e, o)),
  deleteByIds: (ids) => inner.deleteByIds(ids),
  deleteForUser: (u) => inner.deleteForUser(u),
  deleteForFeatures: (f) => inner.deleteForFeatures(f),
  pruneExpired: (l) => inner.pruneExpired(l),
});
const timedPayloads = (inner: SemanticCachePayloadStore): SemanticCachePayloadStore => ({
  isAvailable: () => inner.isAvailable(),
  get: (id) => timed(samples.redisRead, () => inner.get(id)),
  put: (id, sealed, ttl) => timed(samples.redisWrite, () => inner.put(id, sealed, ttl)),
  delete: (ids) => inner.delete(ids),
});
const summary = (values: readonly number[]) => {
  if (values.length === 0) return 'NOT MEASURED';
  const sorted = [...values].sort((a, b) => a - b);
  const r = (x: number) => Math.round(x * 100) / 100;
  return {
    n: sorted.length,
    p50Ms: r(computePercentile(sorted, 50)),
    p95Ms: r(computePercentile(sorted, 95)),
    p99Ms: r(computePercentile(sorted, 99)),
    maxMs: r(sorted[sorted.length - 1] ?? 0),
  };
};

// --- workloads ------------------------------------------------------------------------------------------------

interface Step {
  user: number;
  text: string;
  vector?: number[];
  expect: 'miss' | 'hit';
}

/** Offline: per user, per family: 1 original (miss), 3 paraphrases at cos 0.955-0.99 (hit), 1 near-miss at 0.90. */
function offlineWorkload(users: number, families: number): Step[] {
  const steps: Step[] = [];
  const next = rng(SEED);
  for (let u = 0; u < users; u++) {
    for (let f = 0; f < families; f++) {
      const base = unitVector(SEED + u * 1_000 + f);
      steps.push({ user: u, text: `u${u}f${f}`, vector: base, expect: 'miss' });
      for (let p = 0; p < 3; p++) {
        const similarity = 0.955 + next() * 0.035;
        steps.push({
          user: u,
          text: `u${u}f${f}p${p}`,
          vector: withSimilarity(base, similarity, SEED + u * 1_000 + f * 10 + p + 500_000),
          expect: 'hit',
        });
      }
      steps.push({
        user: u,
        text: `u${u}f${f}n`,
        vector: withSimilarity(base, 0.9, SEED + u * 1_000 + f + 900_000),
        expect: 'miss',
      });
    }
  }
  return steps;
}

/** Live: real questions. Paraphrases avoid contrastive words so the guard signature matches. */
const LIVE_FAMILIES: Array<[string, string, string]> = [
  [
    'What is progressive overload in strength training?',
    'Can you explain progressive overload for strength training?',
    'How does progressive overload work in strength training?',
  ],
  [
    'What are good vegetarian protein sources for muscle building?',
    'Which vegetarian foods are rich in protein for muscle building?',
    'Suggest vegetarian protein foods for muscle building',
  ],
  [
    'How should I warm up for a squat session?',
    'What is a good warm up routine for squat sessions?',
    'Give me a warm up for squat day',
  ],
  [
    'Why is sleep important for muscle recovery?',
    'How does sleep help muscle recovery?',
    'What role does sleep play in muscle recovery?',
  ],
  [
    'What is the difference between compound and isolation exercises?',
    'Explain compound versus isolation exercises',
    'Compound vs isolation exercises, what is the difference?',
  ],
];

// --- main -----------------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  const adminUrl = arg('admin-url') ?? process.env.BENCH_DATABASE_ADMIN_URL;
  const redisUrl = arg('redis-url') ?? process.env.BENCH_REDIS_URL;
  if (!adminUrl || !redisUrl) throw new Error('--admin-url and --redis-url are required (local servers).');
  requireLocal(adminUrl, '--admin-url');
  requireLocal(redisUrl, '--redis-url');
  const live = flag('live');
  if (live && !flag('confirm-live'))
    throw new Error('--live calls Gemini (billed). Add --confirm-live to proceed.');
  const maxGeminiCalls = Number(arg('max-gemini-calls') ?? 40);
  const users = Number(arg('users') ?? 10);
  const families = Number(arg('families') ?? 5);

  // Throwaway database, migrated from this checkout.
  const dbName = `bench_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${quoteIdentifier(dbName)}`);
  const dbUrl = new URL(adminUrl);
  dbUrl.pathname = `/${dbName}`;
  const pool = createPool({
    url: dbUrl.toString(),
    poolMax: 10,
    connectionTimeoutMs: 5_000,
    idleTimeoutMs: 10_000,
    statementTimeoutMs: 10_000,
    ssl: 'disable',
  });
  const redisConfig = parseRedisConfig(
    { REDIS_URL: redisUrl, REDIS_KEY_PREFIX: `bench-${randomBytes(4).toString('hex')}` },
    { isProduction: false, nodeEnv: 'test' },
  ).config;
  if (!redisConfig) throw new Error('Invalid --redis-url');
  const redis = new RedisConnection(redisConfig);

  try {
    await runMigrations({ pool, directory: path.resolve(import.meta.dirname, '../../migrations') });
    if (!(await redis.start())) throw new Error('Redis did not become ready');
    const hasher = new HmacKeyedHasher(BENCH_SECRET);
    const metrics = new SemanticCacheMetrics();
    const config = { ...DISABLED_SEMANTIC_CACHE, enabled: true, lookupTimeoutMs: 2_000 };
    const cache = new SemanticResponseCache({
      config,
      index: timedIndex(new PgSemanticCacheIndex(new Database(pool))),
      payloads: timedPayloads(
        new RedisSemanticCacheStore(redis, new RedisKeyspace(redisConfig.keyPrefix, hasher)),
      ),
      cipher: new SemanticCacheCipher(BENCH_SECRET),
      hasher,
      metrics,
      // Same default rates GeminiRuntimeService uses when the admin pricing table has no entry: an ESTIMATE.
      estimateCostUsd: (_m, input, output, cached) =>
        (input * 0.075 + output * 0.3 + cached * 0.01875) / 1_000_000,
    });

    const userCount = live ? 1 : users;
    const userIds: string[] = [];
    for (let u = 0; u < userCount; u++) {
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO users (email, display_name, password_hash, role, status) VALUES ($1, $2, 'x', 'member', 'active') RETURNING id`,
        [`bench-${u}-${randomUUID()}@example.test`, `Bench ${u}`],
      );
      userIds.push(rows[0]!.id);
    }

    const context: UserFitnessContext = {
      profile: {
        displayName: 'Bench',
        sex: null,
        age: 30,
        heightCm: 175,
        currentWeightKg: 72,
        targetWeightKg: 75,
        primaryGoal: 'build_muscle',
        experienceLevel: 'intermediate',
        preferredWorkoutPlace: 'gym',
        workoutDaysPerWeek: 4,
        dietType: 'vegetarian',
        dailyCalorieTarget: 2600,
        dailyProteinGrams: 130,
      },
      todayNutrition: {
        caloriesConsumed: 0,
        proteinGrams: 0,
        carbsGrams: 0,
        fatGrams: 0,
        waterIntakeMl: 0,
        calorieTarget: 2600,
        proteinTarget: 130,
      },
      recentWorkouts: [],
      todayPlannedWorkout: null,
      activeGoals: [],
      latestWeightKg: 72,
    };

    let geminiCalls = 0;
    const aiSecret = process.env.AI_BACKEND_SERVICE_SECRET;
    const aiUrl = arg('ai-url');
    if (live && (!aiUrl || !aiSecret))
      throw new Error('--live needs --ai-url and AI_BACKEND_SERVICE_SECRET.');
    const ai = live ? new PythonAiClient({ baseUrl: aiUrl!, serviceSecret: aiSecret! }) : null;
    const model = arg('model') ?? 'gemini-3.5-flash-lite';
    const chat = ai
      ? new PythonCoachChatService({
          client: ai,
          resolveModels: () => Promise.resolve({ primary: model, fallback: null }),
          pythonTimeoutMs: 25_000,
        })
      : null;

    const embed = async (step: Step): Promise<QueryEmbedding> => {
      if (!ai)
        return {
          vector: step.vector!,
          model: 'gemini-embedding-001',
          taskType: 'RETRIEVAL_QUERY',
          dimensions: DIMS,
          inputTokens: 0,
          durationMs: 0,
        };
      const start = performance.now();
      const r = await ai.embed({
        userId: 'system',
        requestId: `bench-${randomUUID()}`,
        texts: [step.text],
        taskType: 'RETRIEVAL_QUERY',
        dimensions: DIMS,
      });
      const durationMs = performance.now() - start;
      samples.embedding.push(durationMs);
      return {
        vector: r.embeddings[0]!,
        model: r.usage.model,
        taskType: 'RETRIEVAL_QUERY',
        dimensions: DIMS,
        inputTokens: r.usage.inputTokens,
        durationMs,
      };
    };
    const generate = async (userId: string, text: string): Promise<CachedGenerationUsage | null> => {
      if (!chat) return null;
      if (geminiCalls >= maxGeminiCalls) throw new Error(`--max-gemini-calls (${maxGeminiCalls}) reached`);
      geminiCalls += 1;
      return timed(samples.generation, () =>
        runWithAiRequestContext({ userId, action: 'coach_chat', dispatched: false }, async () => {
          await chat.generateCoachResponse(text, context);
          const u = currentAiRequestContext()?.providerUsage;
          return u
            ? {
                model: u.model,
                inputTokens: u.inputTokens,
                outputTokens: u.outputTokens,
                cachedTokens: u.cachedTokens,
                thinkingTokens: u.thinkingTokens,
              }
            : null;
        }),
      );
    };

    const steps: Step[] = live
      ? LIVE_FAMILIES.flatMap(([q, ...paraphrases]) => [
          { user: 0, text: q, expect: 'miss' as const },
          ...paraphrases.map((p) => ({ user: 0, text: p, expect: 'hit' as const })),
        ])
      : offlineWorkload(users, families);

    // A. Normal request (live only): embedding is not needed without a cache; just the model call.
    if (live) {
      for (const step of steps) {
        const start = performance.now();
        await generate(userIds[step.user]!, step.text);
        samples.normal.push(performance.now() - start);
      }
    }

    // B / C. With the cache.
    let unexpected = 0;
    for (const step of steps) {
      const userId = userIds[step.user]!;
      const material = live
        ? coachExactMatchMaterial({ message: step.text, context, memories: [] })
        : `{"bench":${step.user}}`;
      const start = performance.now();
      const embedding = await embed(step);
      const lookupStart = performance.now();
      const result = await cache.lookup(
        {
          userId,
          feature: 'coach_chat',
          generationModel: model,
          exactMatchMaterial: material,
          embedding,
          embeddingComputedForCache: true,
        },
        (v) => v,
      );
      const lookupMs = performance.now() - lookupStart;
      if (result.kind === 'hit') {
        samples.hit.push(performance.now() - start);
        samples.hitLookup.push(lookupMs);
      } else if (result.kind === 'miss') {
        const usage = await generate(userId, step.text);
        const storeStart = performance.now();
        await cache.store(result.ticket, { text: `answer for ${step.text}` }, usage);
        const storeMs = performance.now() - storeStart;
        samples.miss.push(performance.now() - start);
        // What the cache adds to a request it cannot answer: the failed lookup plus storing the new answer.
        samples.missOverhead.push(lookupMs + storeMs);
      }
      if (result.kind !== step.expect) unexpected += 1;
    }

    const snapshot = metrics.getSnapshot();
    const report = {
      benchmark: 'semantic-cache',
      mode: live ? 'live' : 'offline',
      seed: SEED,
      environment: {
        node: process.version,
        postgres: (await pool.query<{ v: string }>("SELECT current_setting('server_version') AS v")).rows[0]
          ?.v,
        pgvector: (
          await pool.query<{ v: string }>(`SELECT extversion AS v FROM pg_extension WHERE extname = 'vector'`)
        ).rows[0]?.v,
        note: 'Local loopback servers; numbers are for this machine only.',
      },
      workload: {
        requests: steps.length,
        users: userCount,
        expectedHits: steps.filter((s) => s.expect === 'hit').length,
        unexpectedOutcomes: unexpected,
        threshold: config.similarityThreshold,
      },
      latency: {
        A_normal_gemini_request: live
          ? summary(samples.normal)
          : 'NOT MEASURED (offline mode: no Gemini calls)',
        B_cache_hit_total: summary(samples.hit),
        B_cache_hit_lookup_only: summary(samples.hitLookup),
        C_cache_miss_total: summary(samples.miss),
        C_cache_miss_overhead_lookup_plus_store: summary(samples.missOverhead),
        embedding: live ? summary(samples.embedding) : 'NOT MEASURED (offline mode: synthetic embeddings)',
        generation: live ? summary(samples.generation) : 'NOT MEASURED (offline mode)',
        vectorSearch: summary(samples.vectorSearch),
        redisRead: summary(samples.redisRead),
        redisWrite: summary(samples.redisWrite),
        indexInsert: summary(samples.indexInsert),
      },
      cache: {
        hits: snapshot.hits,
        misses: snapshot.misses,
        stores: snapshot.stores,
        hitRate: snapshot.hitRate,
        hitSimilarityAverage: snapshot.similarity.hitAverage,
        bestCandidateHistogram: snapshot.similarity.bestCandidateHistogram,
      },
      savings: live
        ? { ...snapshot.savings, geminiCallsMade: geminiCalls }
        : {
            geminiCallsAvoided: snapshot.savings.geminiCallsAvoided,
            tokens: 'NOT MEASURED (offline mode)',
            costUsd: 'NOT MEASURED (offline mode)',
          },
    };
    const json = JSON.stringify(report, null, 2);
    console.log(json);
    const out = arg('out');
    if (out) writeFileSync(out, `${json}\n`);
  } finally {
    await redis.stop();
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(dbName)} WITH (FORCE)`);
    await admin.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
