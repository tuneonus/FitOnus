import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../../../src/database/transaction.js';
import { createCoachModule } from '../../../src/modules/coach/index.js';
import type {
  ConversationRepository,
  GeminiService,
  UserContextRepository,
} from '../../../src/modules/coach/application/ports.js';
import { CoachSemanticCache } from '../../../src/modules/coach/application/services/coach-semantic-cache.js';
import type { CoachChatStreamService } from '../../../src/modules/coach/application/stream-ports.js';
import { ChatWithCoachUseCase } from '../../../src/modules/coach/application/use-cases/chat-with-coach.js';
import { ManageMemoriesUseCase } from '../../../src/modules/coach/application/use-cases/manage-memories.js';
import { StreamCoachChatUseCase } from '../../../src/modules/coach/application/use-cases/stream-coach-chat.js';
import type { CoachStreamEvent } from '../../../src/modules/coach/domain/coach-stream.types.js';
import type { CoachResponse, UserFitnessContext } from '../../../src/modules/coach/domain/coach.types.js';
import { KnowledgeService } from '../../../src/modules/knowledge/application/knowledge-service.js';
import type { KnowledgeRepository } from '../../../src/modules/knowledge/domain/knowledge.types.js';
import { AppError } from '../../../src/shared/errors/app-error.js';
import {
  recordAiProviderUsage,
  runWithAiRequestContext,
  type AiProviderUsage,
  type AiUsageGate,
} from '../../../src/shared/ai/ai-usage.js';
import type { PythonAiClient } from '../../../src/shared/ai/python-ai-client.js';
import { DISABLED_SEMANTIC_CACHE } from '../../../src/shared/ai/semantic-cache/semantic-cache-config.js';
import { SemanticCacheMetrics } from '../../../src/shared/ai/semantic-cache/semantic-cache-metrics.js';
import {
  RedisSemanticCacheStore,
  SemanticCacheCipher,
} from '../../../src/shared/ai/semantic-cache/redis-semantic-cache-store.js';
import { SemanticResponseCache } from '../../../src/shared/ai/semantic-cache/semantic-response-cache.js';
import { RedisKeyspace } from '../../../src/shared/redis/redis-keyspace.js';
import { HmacKeyedHasher } from '../../../src/shared/security/hmac-keyed-hasher.js';
import { FakeRedisGateway } from '../../helpers/fake-redis-gateway.js';
import {
  InMemorySemanticCacheIndex,
  queryEmbedding,
  unitVector,
  vectorWithSimilarity,
} from '../../helpers/semantic-cache-fakes.js';

const SECRET = 'test-hmac-secret-that-is-at-least-32-characters-long';
const MODEL = 'gemini-3.5-flash-lite';
const ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const QUESTION = 'What are good vegetarian protein sources for muscle building?';
// No contrastive words ("most", "before", ...) on purpose: those change the guard signature and force a miss.
const PARAPHRASE = 'Which vegetarian foods are rich in protein for muscle building?';
const UNRELATED = 'How do I improve my squat depth and technique?';

const BASE = unitVector(42);
/** The "embedding model": paraphrases land at cosine 0.97, unrelated questions at 0.55. */
const VECTORS: Record<string, readonly number[]> = {
  [QUESTION]: BASE,
  [PARAPHRASE]: vectorWithSimilarity(BASE, 0.97, 43),
  [UNRELATED]: vectorWithSimilarity(BASE, 0.55, 44),
};
const vectorFor = (text: string) => VECTORS[text] ?? unitVector(text.length + 1_000);

const USAGE: AiProviderUsage = {
  model: MODEL,
  isFallback: false,
  inputTokens: 900,
  outputTokens: 220,
  cachedTokens: 0,
  thinkingTokens: 0,
};

const fitnessContext = (caloriesConsumed = 0): UserFitnessContext => ({
  profile: {
    displayName: 'Ravi',
    sex: 'male',
    age: 31,
    heightCm: 172,
    currentWeightKg: 70,
    targetWeightKg: 74,
    primaryGoal: 'build_muscle',
    experienceLevel: 'intermediate',
    preferredWorkoutPlace: 'gym',
    workoutDaysPerWeek: 4,
    dietType: 'vegetarian',
    dailyCalorieTarget: 2600,
    dailyProteinGrams: 130,
  },
  todayNutrition: {
    caloriesConsumed,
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
  latestWeightKg: 70,
});

function harness() {
  const redis = new FakeRedisGateway();
  const index = new InMemorySemanticCacheIndex();
  index.clock = redis.clock;
  const hasher = new HmacKeyedHasher(SECRET);
  const metrics = new SemanticCacheMetrics();
  const sharedCache = new SemanticResponseCache({
    config: { ...DISABLED_SEMANTIC_CACHE, enabled: true },
    index,
    payloads: new RedisSemanticCacheStore(redis, new RedisKeyspace('onusfit:test', hasher)),
    cipher: new SemanticCacheCipher(SECRET),
    hasher,
    metrics,
    now: () => redis.clock,
  });

  const knowledge = {
    searchHybrid: vi.fn(() => Promise.resolve([])),
    searchHybridWithEmbedding: vi.fn((text: string) =>
      Promise.resolve({ chunks: [], queryEmbedding: queryEmbedding(vectorFor(text)) }),
    ),
    embedQuery: vi.fn((text: string) => Promise.resolve(queryEmbedding(vectorFor(text)))),
    buildRagContext: vi.fn(() => ({ items: [], citations: [], totalTokens: 0 })),
  };
  const coachCache = new CoachSemanticCache({
    cache: sharedCache,
    resolveGenerationModel: () => Promise.resolve(MODEL),
    embedQuery: (text) => knowledge.embedQuery(text),
  });

  let calories = 0;
  const userContextRepo: UserContextRepository = {
    getUserFitnessContext: vi.fn(() => Promise.resolve(fitnessContext(calories))),
  };

  // The gate runs `work` inside a real AI request context, like AiUsageGateService.
  const gateRuns: string[] = [];
  let refuse = false;
  const gate: AiUsageGate = {
    assertEnabled: () => Promise.resolve(),
    run: (request, work) => {
      gateRuns.push(request.userId);
      if (refuse)
        return Promise.reject(new AppError('rate_limited', 'AI_QUOTA_EXCEEDED', 'Daily limit reached.'));
      return runWithAiRequestContext(
        { userId: request.userId, action: request.action, dispatched: false },
        work,
      );
    },
  };

  let reply: CoachResponse = {
    text: 'Paneer, lentils, tofu and Greek yogurt.',
    followUps: [],
    sources: ['Profile'],
  };
  let usage: AiProviderUsage = USAGE;
  const model: GeminiService = {
    generateCoachResponse: vi.fn(() => {
      recordAiProviderUsage(usage); // what callPythonAi does after a successful call
      return Promise.resolve(reply);
    }),
    generateInsights: vi.fn(),
  };

  const chat = new ChatWithCoachUseCase(
    userContextRepo,
    model,
    gate,
    undefined,
    undefined,
    knowledge as unknown as KnowledgeService,
    undefined,
    undefined,
    undefined,
    undefined,
    coachCache,
  );

  return {
    redis,
    index,
    metrics,
    sharedCache,
    coachCache,
    knowledge,
    userContextRepo,
    gate,
    gateRuns,
    model,
    chat,
    setCalories: (value: number) => (calories = value),
    setReply: (value: CoachResponse) => (reply = value),
    setUsage: (value: AiProviderUsage) => (usage = value),
    refuseGate: () => (refuse = true),
  };
}

describe('AI Coach with the semantic response cache', () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => {
    h = harness();
  });

  describe('request/response chat', () => {
    it('answers a paraphrase from the cache without calling the model, still through the usage gate', async () => {
      const first = await h.chat.execute({ userId: ALICE, message: QUESTION });
      const second = await h.chat.execute({ userId: ALICE, message: PARAPHRASE });
      expect(h.model.generateCoachResponse).toHaveBeenCalledTimes(1);
      expect(second.text).toBe(first.text);
      expect(second).toEqual({ text: first.text, followUps: [], sources: ['Profile'] });
      // Authorization, feature flag and quota ran for the hit as well.
      expect(h.gateRuns).toEqual([ALICE, ALICE]);
      // The RAG embedding was reused: no extra embedding call for the cache.
      expect(h.knowledge.embedQuery).not.toHaveBeenCalled();
      expect(h.metrics.getSnapshot()).toMatchObject({ hits: 1, misses: 1, stores: 1 });
      expect(h.metrics.getSnapshot().savings.cacheOnlyEmbeddingCalls).toBe(0);
    });

    it('misses when a contrastive word changes the question (guard signature)', async () => {
      await h.chat.execute({ userId: ALICE, message: QUESTION });
      // Same vector as the paraphrase, but "most" is a contrastive term the first question did not have.
      VECTORS['Which vegetarian foods give the most protein for muscle building?'] = VECTORS[PARAPHRASE]!;
      await h.chat.execute({
        userId: ALICE,
        message: 'Which vegetarian foods give the most protein for muscle building?',
      });
      expect(h.model.generateCoachResponse).toHaveBeenCalledTimes(2);
    });

    it('calls the model for a question with a different meaning', async () => {
      await h.chat.execute({ userId: ALICE, message: QUESTION });
      await h.chat.execute({ userId: ALICE, message: UNRELATED });
      expect(h.model.generateCoachResponse).toHaveBeenCalledTimes(2);
    });

    it("never serves one member's cached answer to another member", async () => {
      await h.chat.execute({ userId: ALICE, message: QUESTION });
      await h.chat.execute({ userId: BOB, message: QUESTION });
      expect(h.model.generateCoachResponse).toHaveBeenCalledTimes(2);
    });

    it("calls the model again once the member's fitness data changed (fresh state)", async () => {
      await h.chat.execute({ userId: ALICE, message: QUESTION });
      h.setCalories(650); // a meal was logged
      await h.chat.execute({ userId: ALICE, message: PARAPHRASE });
      expect(h.model.generateCoachResponse).toHaveBeenCalledTimes(2);
    });

    it('bypasses follow-ups that carry conversation history', async () => {
      await h.chat.execute({
        userId: ALICE,
        message: QUESTION,
        history: [
          { role: 'user', text: 'I am vegetarian' },
          { role: 'assistant', text: 'Noted.' },
        ],
      });
      expect(h.index.rows.size).toBe(0);
      expect(h.metrics.getSnapshot().bypassesByReason).toEqual({ has_history: 1 });
    });

    it('bypasses sensitive questions entirely: no lookup, no storage', async () => {
      const sensitive = 'Can I take whey protein with my thyroid medication for muscle building?';
      await h.chat.execute({ userId: ALICE, message: sensitive });
      await h.chat.execute({ userId: ALICE, message: sensitive });
      expect(h.model.generateCoachResponse).toHaveBeenCalledTimes(2);
      expect(h.index.rows.size).toBe(0);
      expect(h.index.searches).toBe(0);
      // Not even the embedding was captured for the cache.
      expect(h.knowledge.searchHybridWithEmbedding).not.toHaveBeenCalled();
      expect(h.metrics.getSnapshot().bypassesByReason).toEqual({ sensitive_health: 2 });
    });

    it('does not store answers produced with tool calls or blocks', async () => {
      h.setReply({ text: 'I logged that meal.', toolCalls: ['log_meal'] });
      await h.chat.execute({ userId: ALICE, message: QUESTION });
      h.setReply({
        text: 'Here is a plan.',
        blocks: [{ type: 'link', label: 'Plan', description: 'Open', route: '/plan' }],
      });
      await h.chat.execute({ userId: ALICE, message: QUESTION });
      expect(h.index.rows.size).toBe(0);
      expect(h.metrics.getSnapshot().storeSkipsByReason).toEqual({ tool_calls: 1, blocks: 1 });
    });

    it('does not store an answer the fallback model produced', async () => {
      h.setUsage({ ...USAGE, model: 'gemini-3.1-flash-lite', isFallback: true });
      await h.chat.execute({ userId: ALICE, message: QUESTION });
      expect(h.index.rows.size).toBe(0);
      expect(h.metrics.getSnapshot().storeSkipsByReason).toEqual({ fallback_model: 1 });
    });

    it('12. embedding failure: the request is answered by the model and nothing is cached', async () => {
      h.knowledge.searchHybridWithEmbedding.mockRejectedValue(new Error('embed down'));
      const result = await h.chat.execute({ userId: ALICE, message: QUESTION });
      expect(result.text).toContain('Paneer');
      expect(h.model.generateCoachResponse).toHaveBeenCalledTimes(1);
      // RAG already tried to embed: the cache does not try a second time on the request path.
      expect(h.knowledge.embedQuery).not.toHaveBeenCalled();
      expect(h.metrics.getSnapshot().bypassesByReason).toEqual({ embedding_unavailable: 1 });
    });

    it('a cached answer never bypasses the usage gate (quota exhausted still refuses)', async () => {
      await h.chat.execute({ userId: ALICE, message: QUESTION });
      h.refuseGate();
      await expect(h.chat.execute({ userId: ALICE, message: PARAPHRASE })).rejects.toMatchObject({
        code: 'AI_QUOTA_EXCEEDED',
      });
      expect(h.index.searches).toBe(1); // only the first request's lookup ran
    });

    it('Redis down: answered by the model, no error', async () => {
      h.redis.available = false;
      const result = await h.chat.execute({ userId: ALICE, message: QUESTION });
      expect(result.text).toContain('Paneer');
      expect(h.metrics.getSnapshot().bypassesByReason).toEqual({ redis_unavailable: 1 });
    });

    it('pgvector down: answered by the model, no error', async () => {
      h.index.failWith = new Error('relation "ai_semantic_cache_entries" does not exist');
      const result = await h.chat.execute({ userId: ALICE, message: QUESTION });
      expect(result.text).toContain('Paneer');
      expect(h.metrics.getSnapshot().missesByReason).toEqual({ lookup_error: 1 });
    });

    it("deleting memories erases the member's cached answers", async () => {
      await h.chat.execute({ userId: ALICE, message: QUESTION });
      expect(h.index.rows.size).toBe(1);
      const memoryRepo = { clearAll: vi.fn(() => Promise.resolve()) };
      const memories = new ManageMemoriesUseCase(memoryRepo as never, (userId) =>
        h.coachCache.invalidateUser(userId),
      );
      await memories.clearAll(ALICE);
      expect(h.index.rows.size).toBe(0);
      expect(h.redis.keys()).toEqual([]);
    });
  });

  describe('streaming chat', () => {
    function streamHarness(events: (traceId: string) => CoachStreamEvent[]) {
      const streamReply = vi.fn<CoachChatStreamService['streamReply']>(async (request, onEvent) => {
        for (const event of events(request.requestId)) await onEvent(event);
      });
      const messages: Array<{ role: string; text: string }> = [];
      const conversationRepo = {
        getConversation: vi.fn(() => Promise.resolve(null)),
        createConversation: vi.fn(() => Promise.resolve({ id: 'conv-1' })),
        addMessage: vi.fn((_u: string, _c: string, m: { role: string; text: string }) => {
          messages.push(m);
          return Promise.resolve();
        }),
        getMessages: vi.fn(() => Promise.resolve([])),
      };
      const useCase = new StreamCoachChatUseCase({
        userContextRepo: h.userContextRepo,
        streamService: { streamReply },
        aiUsageGate: h.gate,
        streamingEnabled: true,
        conversationRepo: conversationRepo as unknown as ConversationRepository,
        knowledgeService: h.knowledge as unknown as KnowledgeService,
        semanticCache: h.coachCache,
      });
      const run = async (userId: string, message: string) => {
        const received: CoachStreamEvent[] = [];
        await useCase.execute(
          { userId, message },
          { onEvent: (e) => Promise.resolve(void received.push(e)) },
        );
        return received;
      };
      return { streamReply, run, messages };
    }

    const live =
      (mode: 'direct' | 'agent_native', withTool = false) =>
      (traceId: string): CoachStreamEvent[] => {
        const at = '2026-11-26T10:00:00.000Z';
        const text = 'Paneer, lentils and tofu.';
        return [
          { type: 'start', traceId, seq: 1, model: MODEL, mode, timestamp: at },
          ...(withTool
            ? [
                {
                  type: 'status',
                  traceId,
                  seq: 2,
                  stage: 'tool_calling',
                  message: 'x',
                  toolName: 'get_meals',
                  timestamp: at,
                } as const,
              ]
            : []),
          { type: 'delta', traceId, seq: 3, textDelta: text, timestamp: at },
          {
            type: 'complete',
            traceId,
            seq: 4,
            response: { text, followUps: [], sources: [] },
            usage: { ...USAGE, totalTokens: 1_120, durationMs: 900 },
            timestamp: at,
          },
        ];
      };

    it('serves a paraphrase as start/delta/complete without opening a model stream', async () => {
      const s = streamHarness(live('direct'));
      await s.run(ALICE, QUESTION);
      const cached = await s.run(ALICE, PARAPHRASE);
      expect(s.streamReply).toHaveBeenCalledTimes(1);
      expect(cached.map((e) => e.type)).toEqual(['start', 'delta', 'complete']);
      expect(cached[0]).toMatchObject({
        type: 'start',
        mode: 'direct',
        model: MODEL,
        conversationId: 'conv-1',
      });
      expect(cached[1]).toMatchObject({ type: 'delta', textDelta: 'Paneer, lentils and tofu.' });
      expect(cached[2]).toMatchObject({
        type: 'complete',
        response: { text: 'Paneer, lentils and tofu.', conversationId: 'conv-1' },
      });
      expect(cached[2]).not.toHaveProperty('usage'); // no provider usage for a request that made no call
      // Persisted exactly like a live reply (user + assistant, twice).
      expect(s.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
      expect(h.gateRuns).toEqual([ALICE, ALICE]);
    });

    it('does not cache agent-mode or tool-using streams', async () => {
      const agent = streamHarness(live('agent_native'));
      await agent.run(ALICE, QUESTION);
      const tools = streamHarness(live('direct', true));
      await tools.run(ALICE, QUESTION);
      expect(h.index.rows.size).toBe(0);
      expect(h.metrics.getSnapshot().storeSkipsByReason).toEqual({ not_direct_mode: 1, tool_activity: 1 });
    });

    it('keeps the stream and the request/response tiers apart', async () => {
      await h.chat.execute({ userId: ALICE, message: QUESTION });
      const s = streamHarness(live('direct'));
      await s.run(ALICE, PARAPHRASE);
      expect(s.streamReply).toHaveBeenCalledTimes(1);
    });
  });

  describe('composition', () => {
    it('a knowledge-base change drops every cached coach answer (wired by createCoachModule)', async () => {
      await h.chat.execute({ userId: ALICE, message: QUESTION });
      expect(h.index.rows.size).toBe(1);

      const repo = { updateDocumentStatus: vi.fn(() => Promise.resolve({ id: 'doc-1' })) };
      const knowledgeService = new KnowledgeService(
        repo as unknown as KnowledgeRepository,
        {} as PythonAiClient,
      );
      createCoachModule({
        basePath: '/api/v1/coach',
        db: {} as Database,
        chatService: h.model,
        insightsService: h.model,
        speechTranscriber: { transcribe: vi.fn() },
        aiUsageGate: h.gate,
        knowledgeService,
        semanticCache: { cache: h.sharedCache, resolveGenerationModel: () => Promise.resolve(MODEL) },
      });
      await knowledgeService.updateDocumentStatus('acsm-squat', false);
      await vi.waitFor(() => expect(h.metrics.getSnapshot().invalidations.feature).toBe(1));
      expect(h.index.rows.size).toBe(0);
      expect(h.redis.keys()).toEqual([]);
    });

    it('builds no coach cache when the shared cache is disabled', () => {
      const disabled = new SemanticResponseCache({
        config: DISABLED_SEMANTIC_CACHE,
        index: h.index,
        payloads: new RedisSemanticCacheStore(h.redis, new RedisKeyspace('x', new HmacKeyedHasher(SECRET))),
        cipher: new SemanticCacheCipher(SECRET),
        hasher: new HmacKeyedHasher(SECRET),
      });
      const coach = createCoachModule({
        basePath: '/api/v1/coach',
        db: {} as Database,
        chatService: h.model,
        insightsService: h.model,
        speechTranscriber: { transcribe: vi.fn() },
        aiUsageGate: h.gate,
        semanticCache: { cache: disabled, resolveGenerationModel: () => Promise.resolve(MODEL) },
      });
      expect(coach.semanticCache).toBeUndefined();
    });
  });
});
