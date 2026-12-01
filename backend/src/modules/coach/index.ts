import type { RequestHandler } from 'express';
import type { Database } from '../../database/transaction.js';
import type { AiUsageGate } from '../../shared/ai/ai-usage.js';
import type { SemanticCache } from '../../shared/ai/semantic-cache/semantic-cache.types.js';
import type { RouteGroup } from '../../shared/http/route.js';
import type { Logger } from '../../shared/logging/logger.js';
import type {
  IExerciseRepository,
  IPersonalRecordRepository,
  IWorkoutSessionRepository,
} from '../workouts/index.js';
import type { IMealRepository, IUserProfileTargetPort, IWaterRepository } from '../nutrition/index.js';
import type { IWeightRepository } from '../progress/index.js';
import type { KnowledgeService } from '../knowledge/index.js';
import type { ProfileWithIdentity } from '../profile/index.js';
import type {
  AiBackendWarmUp,
  CoachChatService,
  CoachInsightsService,
  GeminiService,
  MemoryEmbedder,
  MemoryExtractor,
  SpeechTranscriber,
} from './application/ports.js';
import type { CoachChatStreamService } from './application/stream-ports.js';
import { InMemoryStreamDedupStore } from './application/services/in-memory-stream-dedup-store.js';
import { CoachSemanticCache } from './application/services/coach-semantic-cache.js';
import {
  FailoverStreamDedupStore,
  RedisStreamDedupStore,
  StreamReplayCipher,
} from './infrastructure/redis-stream-dedup-store.js';
import { RedisIdempotencyStore } from '../../shared/idempotency/redis-idempotency-store.js';
import type { RedisGateway } from '../../shared/redis/redis-gateway.js';
import type { RedisKeyspace } from '../../shared/redis/redis-keyspace.js';
import { RedisDistributedLock } from '../../shared/redis/redis-lock.js';
import {
  ClusterTokenReplayGuard,
  RedisOneTimeTokenGuard,
} from '../../shared/redis/redis-one-time-token-guard.js';
import { ChatWithCoachUseCase } from './application/use-cases/chat-with-coach.js';
import { StreamCoachChatUseCase } from './application/use-cases/stream-coach-chat.js';
import { GetCoachInsightsUseCase } from './application/use-cases/get-coach-insights.js';
import { ManageConversationsUseCase } from './application/use-cases/manage-conversations.js';
import { ManageMemoriesUseCase } from './application/use-cases/manage-memories.js';
import { MemoryExtractionWorker } from './application/services/memory-extraction-worker.js';
import { PgUserContextRepository } from './infrastructure/pg-user-context-repository.js';
import { PgConversationRepository } from './infrastructure/pg-conversation-repository.js';
import { PgMemoryRepository } from './infrastructure/pg-memory-repository.js';
import { PgMemoryExtractionJobQueue } from './infrastructure/pg-memory-job-queue.js';
import { createCoachController, type CoachController } from './interface/coach.controller.js';
import { createCoachRoutes } from './interface/coach.routes.js';
import {
  createInternalToolsController,
  type InternalToolsController,
} from './interface/internal-tools.controller.js';
import { createInternalToolsRoutes, toolReplayCache } from './interface/internal-tools.routes.js';

export * from './domain/coach.types.js';
export * from './domain/coach-history.types.js';
export * from './domain/coach-memory.types.js';
export * from './domain/history-budget.js';
export * from './domain/extraction-job.types.js';
export * from './domain/intent-router.js';
export * from './domain/context-deduplicator.js';
export * from './domain/context-budget.js';
export * from './domain/coach-stream.types.js';
export * from './domain/semantic-cache-policy.js';
export * from './application/services/coach-semantic-cache.js';
export * from './application/services/context-assembler.js';
export * from './application/ports.js';
export * from './application/stream-ports.js';
export * from './application/use-cases/chat-with-coach.js';
export * from './application/use-cases/stream-coach-chat.js';
export * from './application/use-cases/get-coach-insights.js';
export * from './application/use-cases/manage-conversations.js';
export * from './application/use-cases/manage-memories.js';
export * from './application/services/memory-extraction-worker.js';
export * from './domain/coach-insights.js';
export * from './infrastructure/python-coach-insights-service.js';
export * from './infrastructure/python-coach-chat-service.js';
export * from './infrastructure/python-coach-stream-service.js';
export * from './infrastructure/python-memory-extractor.js';
export * from './infrastructure/python-memory-embedder.js';
export * from './infrastructure/python-speech-transcriber.js';
export * from './infrastructure/pg-user-context-repository.js';
export * from './infrastructure/pg-conversation-repository.js';
export * from './infrastructure/pg-memory-repository.js';
export * from './infrastructure/pg-memory-job-queue.js';
export * from './infrastructure/redis-stream-dedup-store.js';
export * from './application/services/in-memory-stream-dedup-store.js';
export * from './interface/coach.schemas.js';
export * from './interface/coach.controller.js';
export * from './interface/coach.routes.js';
export * from './interface/internal-tools.schemas.js';
export * from './interface/internal-tools.controller.js';
export * from './interface/internal-tools.routes.js';

export interface CoachModule {
  routes: RouteGroup;
  internalToolsRoutes?: RouteGroup;
  userContextRepo: PgUserContextRepository;
  conversationRepo: PgConversationRepository;
  memoryRepo: PgMemoryRepository;
  memoryJobQueue?: PgMemoryExtractionJobQueue;
  memoryWorker?: MemoryExtractionWorker;
  /** Chat and insights generation behind one port (both served by the Python AI backend). */
  aiService: GeminiService;
  useCase: ChatWithCoachUseCase;
  streamUseCase?: StreamCoachChatUseCase;
  insightsUseCase: GetCoachInsightsUseCase;
  manageConversations: ManageConversationsUseCase;
  manageMemories: ManageMemoriesUseCase;
  controller: CoachController;
  internalToolsController?: InternalToolsController;
  /** Present only when the semantic response cache is enabled. */
  semanticCache?: CoachSemanticCache;
  /** Present when the composition root supplied one; the server wakes the AI backend with it at startup. */
  aiWarmer?: AiBackendWarmUp;
}

export interface CreateCoachModuleOptions {
  basePath: string;
  internalToolsBasePath?: string;
  serviceSecret?: string;
  db: Database;
  /** Coach chat text generation (the Python AI backend, `PythonCoachChatService`). */
  chatService: CoachChatService;
  /** Optional SSE streaming Coach generation (`PythonCoachStreamService`). */
  streamService?: CoachChatStreamService;
  /** Master feature flag (`AI_COACH_STREAMING_ENABLED`), disabled by default. */
  streamingEnabled?: boolean;
  /** Coach insights generation (the Python AI backend, `PythonCoachInsightsService`). */
  insightsService: CoachInsightsService;
  /** Speech transcription for `POST /coach/transcribe` (the Python AI backend). */
  speechTranscriber: SpeechTranscriber;
  /** Wakes the AI backend for `POST /coach/warmup` (`AiBackendWarmer`). Omitted: the route reports ready. */
  aiWarmer?: AiBackendWarmUp;
  /** Optional memory extractor for background extraction pipeline */
  extractor?: MemoryExtractor;
  /** Optional memory embeddings (vector deduplication, hybrid retrieval, backfill). Omitted: lexical only. */
  memoryEmbedder?: MemoryEmbedder;
  /** Required: chat and insights must never reach Gemini without the feature flag / quota gate. */
  aiUsageGate: AiUsageGate;
  rateLimiter?: RequestHandler;
  /** Observability only (cache events for coach insights and RAG fallback warnings). */
  logger?: Pick<Logger, 'info' | 'warn'>;
  sessionRepo?: IWorkoutSessionRepository;
  personalRecordRepo?: IPersonalRecordRepository;
  exerciseRepo?: IExerciseRepository;
  mealRepo?: IMealRepository;
  waterRepo?: IWaterRepository;
  targetAdapter?: IUserProfileTargetPort;
  weightRepo?: IWeightRepository;
  /** Optional knowledge service for RAG grounding */
  knowledgeService?: KnowledgeService;
  profileRepo?: {
    ensureProfile(userId: string): Promise<ProfileWithIdentity>;
  };
  /**
   * State shared by every API instance: stream in-flight dedup and encrypted replays (fail-open to this process's
   * memory) and the internal tool-token replay check (fail-closed). Omitted (REDIS_URL unset): process memory only.
   */
  redis?: {
    gateway: RedisGateway;
    keyspace: RedisKeyspace;
    /** Root secret the replay encryption key is derived from (HMAC_SECRET). */
    replaySecret: string;
    logger?: Logger;
  };
  /**
   * Semantic response cache (Phase 03), built by the composition root when AI_SEMANTIC_CACHE_ENABLED=true. Omitted:
   * every coach request calls the model, exactly as before.
   */
  semanticCache?: {
    cache: SemanticCache;
    /** The model a coach answer would be generated with now (admin console primary model). */
    resolveGenerationModel: () => Promise<string>;
  };
}

export function createCoachModule(options: CreateCoachModuleOptions): CoachModule {
  const redis = options.redis;
  const streamDedupStore = redis
    ? new FailoverStreamDedupStore({
        primary: new RedisStreamDedupStore({
          idempotency: new RedisIdempotencyStore(redis.gateway, redis.keyspace),
          lock: new RedisDistributedLock(redis.gateway, redis.keyspace),
          cipher: new StreamReplayCipher(redis.replaySecret),
          ...(redis.logger ? { logger: redis.logger } : {}),
        }),
        fallback: new InMemoryStreamDedupStore(),
        isAvailable: () => redis.gateway.isAvailable(),
        ...(redis.logger ? { logger: redis.logger } : {}),
      })
    : undefined;
  const toolReplayGuard = redis
    ? new ClusterTokenReplayGuard({
        redis: new RedisOneTimeTokenGuard(redis.gateway, redis.keyspace, 'ai-tools'),
        local: toolReplayCache,
        component: 'tool_replay',
        ...(redis.logger ? { logger: redis.logger } : {}),
      })
    : undefined;
  const userContextRepo = new PgUserContextRepository(options.db);
  const conversationRepo = new PgConversationRepository(options.db);
  const memoryRepo = new PgMemoryRepository(options.db);
  const memoryJobQueue = new PgMemoryExtractionJobQueue(options.db);
  const knowledgeService = options.knowledgeService;
  const semanticCache =
    options.semanticCache && options.semanticCache.cache.isEnabled()
      ? new CoachSemanticCache({
          cache: options.semanticCache.cache,
          resolveGenerationModel: options.semanticCache.resolveGenerationModel,
          ...(knowledgeService ? { embedQuery: (text: string) => knowledgeService.embedQuery(text) } : {}),
        })
      : undefined;
  if (semanticCache && knowledgeService) {
    // Cached answers are grounded in the knowledge base; when the corpus changes they may be wrong, so drop them.
    const cache = options.semanticCache!.cache;
    knowledgeService.onCorpusChanged(() => {
      void cache.invalidateFeatures(['coach_chat', 'coach_chat_stream'], 'knowledge_changed');
    });
  }
  const aiService: GeminiService = {
    generateCoachResponse: (message, context, history, memories, knowledge) =>
      options.chatService.generateCoachResponse(message, context, history, memories, knowledge),
    generateInsights: (context, lang) => options.insightsService.generateInsights(context, lang),
  };

  const memoryWorker = options.extractor
    ? new MemoryExtractionWorker({
        queue: memoryJobQueue,
        memoryRepo,
        conversationRepo,
        extractor: options.extractor,
        ...(options.memoryEmbedder ? { embedder: options.memoryEmbedder } : {}),
        // Expired memories are erased; so are cached answers that may have been derived from them.
        ...(semanticCache ? { onMemoriesErased: (userId: string) => semanticCache.invalidateUser(userId) } : {}),
        ...(options.logger ? { logger: options.logger } : {}),
      })
    : undefined;

  const useCase = new ChatWithCoachUseCase(
    userContextRepo,
    aiService,
    options.aiUsageGate,
    conversationRepo,
    memoryRepo,
    options.knowledgeService,
    options.logger,
    memoryJobQueue,
    () => memoryWorker?.kick(),
    undefined,
    semanticCache,
  );
  const insightsUseCase = new GetCoachInsightsUseCase(
    userContextRepo,
    aiService,
    options.aiUsageGate,
    options.logger,
  );
  const manageConversations = new ManageConversationsUseCase(conversationRepo);
  // Forgetting memories also forgets cached answers that may have been derived from them (erasure, not just staleness).
  const manageMemories = new ManageMemoriesUseCase(
    memoryRepo,
    semanticCache ? (userId) => semanticCache.invalidateUser(userId) : undefined,
  );

  const streamUseCase = options.streamService
    ? new StreamCoachChatUseCase({
        userContextRepo,
        streamService: options.streamService,
        aiUsageGate: options.aiUsageGate,
        streamingEnabled: Boolean(options.streamingEnabled),
        conversationRepo,
        memoryRepo,
        ...(options.knowledgeService ? { knowledgeService: options.knowledgeService } : {}),
        ...(options.logger ? { logger: options.logger } : {}),
        jobQueue: memoryJobQueue,
        onJobEnqueued: () => {
          memoryWorker?.kick();
        },
        ...(streamDedupStore ? { dedupStore: streamDedupStore } : {}),
        ...(semanticCache ? { semanticCache } : {}),
      })
    : undefined;

  const controller = createCoachController({
    chatWithCoach: useCase,
    ...(streamUseCase ? { streamCoachChat: streamUseCase } : {}),
    getCoachInsights: insightsUseCase,
    manageConversations,
    manageMemories,
    speechTranscriber: options.speechTranscriber,
    ...(options.aiWarmer ? { aiWarmer: options.aiWarmer } : {}),
  });
  const routes = createCoachRoutes(options.basePath, controller, options.rateLimiter);

  let internalToolsRoutes: RouteGroup | undefined;
  let internalToolsController: InternalToolsController | undefined;

  if (
    options.internalToolsBasePath &&
    options.serviceSecret &&
    options.sessionRepo &&
    options.personalRecordRepo &&
    options.exerciseRepo &&
    options.mealRepo &&
    options.waterRepo &&
    options.targetAdapter &&
    options.weightRepo
  ) {
    internalToolsController = createInternalToolsController({
      sessionRepo: options.sessionRepo,
      personalRecordRepo: options.personalRecordRepo,
      exerciseRepo: options.exerciseRepo,
      mealRepo: options.mealRepo,
      waterRepo: options.waterRepo,
      targetAdapter: options.targetAdapter,
      weightRepo: options.weightRepo,
      ...(options.knowledgeService ? { knowledgeService: options.knowledgeService } : {}),
      ...(options.profileRepo ? { profileRepo: options.profileRepo } : {}),
    });
    internalToolsRoutes = createInternalToolsRoutes(options.internalToolsBasePath, internalToolsController, {
      serviceSecret: options.serviceSecret,
      limiter: options.rateLimiter,
      ...(toolReplayGuard ? { replayGuard: toolReplayGuard } : {}),
    });
  }

  return {
    routes,
    internalToolsRoutes,
    userContextRepo,
    conversationRepo,
    memoryRepo,
    memoryJobQueue,
    memoryWorker,
    aiService,
    useCase,
    ...(streamUseCase ? { streamUseCase } : {}),
    insightsUseCase,
    manageConversations,
    manageMemories,
    controller,
    internalToolsController,
    ...(semanticCache ? { semanticCache } : {}),
    ...(options.aiWarmer ? { aiWarmer: options.aiWarmer } : {}),
  };
}
