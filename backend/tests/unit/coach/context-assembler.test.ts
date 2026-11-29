import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KnowledgeService } from '../../../src/modules/knowledge/application/knowledge-service.js';
import type {
  ConversationRepository,
  MemoryRepository,
  UserContextRepository,
} from '../../../src/modules/coach/application/ports.js';
import { CoachContextAssembler } from '../../../src/modules/coach/application/services/context-assembler.js';
import type { UserFitnessContext } from '../../../src/modules/coach/domain/coach.types.js';

describe('CoachContextAssembler', () => {
  const USER_ID = 'test-user-context';

  const mockContext: UserFitnessContext = {
    profile: {
      displayName: 'Karthik',
      sex: 'male',
      age: 28,
      heightCm: 175,
      currentWeightKg: 75,
      targetWeightKg: 70,
      primaryGoal: 'Muscle Hypertrophy',
      experienceLevel: 'intermediate',
      preferredWorkoutPlace: 'Gym',
      workoutDaysPerWeek: 4,
      dietType: 'Non-Vegetarian',
      dailyCalorieTarget: 2500,
      dailyProteinGrams: 150,
    },
    todayNutrition: {
      caloriesConsumed: 1800,
      proteinGrams: 110,
      carbsGrams: 200,
      fatGrams: 55,
      waterIntakeMl: 2500,
      calorieTarget: 2500,
      proteinTarget: 150,
    },
    recentWorkouts: [],
    todayPlannedWorkout: null,
    activeGoals: [],
    latestWeightKg: 75,
  };

  let mockUserContextRepo: UserContextRepository;
  let mockConversationRepo: ConversationRepository;
  let mockMemoryRepo: MemoryRepository;
  let mockKnowledgeService: KnowledgeService;

  beforeEach(() => {
    mockUserContextRepo = {
      getUserFitnessContext: vi.fn().mockResolvedValue(mockContext),
    };

    mockConversationRepo = {
      createConversation: vi.fn(),
      getConversation: vi.fn(),
      listConversations: vi.fn(),
      deleteConversation: vi.fn(),
      getMessages: vi.fn().mockResolvedValue([]),
      addMessage: vi.fn(),
      updateConversation: vi.fn(),
      setMessageFeedback: vi.fn(),
    };

    mockMemoryRepo = {
      listMemories: vi.fn(),
      getMemory: vi.fn(),
      createMemory: vi.fn(),
      updateMemory: vi.fn(),
      deleteMemory: vi.fn(),
      approveSuggestion: vi.fn(),
      dismissSuggestion: vi.fn(),
      clearAll: vi.fn(),
      isMemoryEnabled: vi.fn().mockResolvedValue(true),
      setMemoryEnabled: vi.fn(),
      getActiveMemoriesForContext: vi.fn().mockResolvedValue(['[INJURIES]: Left shoulder impingement']),
      getDedupReferences: vi.fn().mockResolvedValue([]),
      findSimilarMemories: vi.fn().mockResolvedValue([]),
      listMemoriesMissingEmbedding: vi.fn().mockResolvedValue([]),
      saveMemoryEmbedding: vi.fn().mockResolvedValue(false),
      purgeExpiredMemories: vi.fn().mockResolvedValue({ deleted: 0, usersWithExpiredActiveMemories: [] }),
    };

    mockKnowledgeService = {
      searchHybrid: vi.fn().mockResolvedValue([
        {
          id: 'chunk-1',
          documentId: 'doc-1',
          documentSlug: 'bench-press-safety',
          documentTitle: 'Bench Press Safety',
          documentCategory: 'fitness',
          chunkIndex: 0,
          content: 'Keep shoulder blades retracted throughout the movement.',
          tokenCount: 40,
          metadata: {},
          similarity: 0.85,
          textRank: 0.5,
          rrfScore: 0.03,
          createdAt: new Date(),
        },
      ]),
      buildRagContext: vi.fn().mockReturnValue({
        items: [
          {
            documentSlug: 'bench-press-safety',
            documentTitle: 'Bench Press Safety',
            category: 'fitness',
            chunkIndex: 0,
            content: 'Keep shoulder blades retracted throughout the movement.',
            citation: 'Bench Press Safety (Chunk 0)',
            similarity: 0.85,
            rrfScore: 0.03,
          },
        ],
        citations: [],
        formattedPromptSection: '',
        totalTokens: 40,
      }),
    } as unknown as KnowledgeService;
  });

  it('assembles full context for an exercise query', async () => {
    const assembler = new CoachContextAssembler({
      userContextRepo: mockUserContextRepo,
      conversationRepo: mockConversationRepo,
      memoryRepo: mockMemoryRepo,
      knowledgeService: mockKnowledgeService,
    });

    const assembled = await assembler.assemble({
      userId: USER_ID,
      message: 'Can I do bench press with shoulder impingement?',
    });

    expect(assembled.intent).toBe('exercise_coaching');
    expect(assembled.memories).toHaveLength(1);
    expect(assembled.knowledge).toHaveLength(1);
    expect(mockKnowledgeService.searchHybrid).toHaveBeenCalled();
    expect(assembled.tokenStats.totalPromptTokens).toBeGreaterThan(0);
  });

  it('skips RAG and memories for a greeting query to conserve tokens and I/O', async () => {
    const assembler = new CoachContextAssembler({
      userContextRepo: mockUserContextRepo,
      conversationRepo: mockConversationRepo,
      memoryRepo: mockMemoryRepo,
      knowledgeService: mockKnowledgeService,
    });

    const assembled = await assembler.assemble({
      userId: USER_ID,
      message: 'Hi coach, good morning!',
    });

    expect(assembled.intent).toBe('greeting');
    expect(assembled.knowledge).toHaveLength(0);
    expect(assembled.memories).toHaveLength(0);
    expect(mockKnowledgeService.searchHybrid).not.toHaveBeenCalled();
    expect(mockMemoryRepo.getActiveMemoriesForContext).not.toHaveBeenCalled();
  });

  it('budgets client-provided history when supplied', async () => {
    const assembler = new CoachContextAssembler({
      userContextRepo: mockUserContextRepo,
      conversationRepo: mockConversationRepo,
      memoryRepo: mockMemoryRepo,
    });

    const clientHistory = [
      { role: 'user' as const, text: 'Old question' },
      { role: 'assistant' as const, text: 'Old answer' },
      { role: 'user' as const, text: 'Recent question' },
      { role: 'assistant' as const, text: 'Recent answer' },
    ];

    const assembled = await assembler.assemble({
      userId: USER_ID,
      message: 'What next?',
      clientHistory,
    });

    expect(assembled.history.length).toBeGreaterThan(0);
    expect(mockConversationRepo.getMessages).not.toHaveBeenCalled();
  });

  describe('Phase 06 hybrid memory retrieval', () => {
    const embedding = {
      vector: [0.1, 0.2],
      model: 'gemini-embedding-001',
      taskType: 'RETRIEVAL_QUERY',
      dimensions: 768,
      inputTokens: 5,
      durationMs: 3,
    };

    const withEmbeddingService = (embedQuery: ReturnType<typeof vi.fn>) => {
      const service = mockKnowledgeService as unknown as Record<string, unknown>;
      service.embedQuery = embedQuery;
      service.searchHybridWithEmbedding = vi.fn().mockResolvedValue({ chunks: [], queryEmbedding: embedding });
      return mockKnowledgeService;
    };

    it('embeds the message once and shares the vector between memory ranking and RAG', async () => {
      const embedQuery = vi.fn().mockResolvedValue(embedding);
      const knowledgeService = withEmbeddingService(embedQuery);
      const assembler = new CoachContextAssembler({
        userContextRepo: mockUserContextRepo,
        memoryRepo: mockMemoryRepo,
        knowledgeService,
      });

      const assembled = await assembler.assemble({
        userId: USER_ID,
        message: 'Can I do bench press with shoulder impingement?',
        captureQueryEmbedding: true,
      });

      expect(embedQuery).toHaveBeenCalledTimes(1);
      expect(mockMemoryRepo.getActiveMemoriesForContext).toHaveBeenCalledWith(
        USER_ID,
        'Can I do bench press with shoulder impingement?',
        undefined,
        embedding,
      );
      expect(knowledgeService.searchHybridWithEmbedding).toHaveBeenCalledWith(
        'Can I do bench press with shoulder impingement?',
        expect.objectContaining({ queryEmbedding: embedding }),
      );
      expect(knowledgeService.searchHybrid).not.toHaveBeenCalled();
      expect(assembled.queryEmbedding).toBe(embedding);
    });

    it('does not add an embedding call for intents that skip RAG (metric lookups)', async () => {
      const embedQuery = vi.fn().mockResolvedValue(embedding);
      const assembler = new CoachContextAssembler({
        userContextRepo: mockUserContextRepo,
        memoryRepo: mockMemoryRepo,
        knowledgeService: withEmbeddingService(embedQuery),
      });

      await assembler.assemble({ userId: USER_ID, message: 'How much water did I drink today?' });

      expect(embedQuery).not.toHaveBeenCalled();
      expect(mockMemoryRepo.getActiveMemoriesForContext).toHaveBeenCalledWith(
        USER_ID,
        'How much water did I drink today?',
        undefined,
        null,
      );
    });

    it('falls back to keyword memory ranking and unchanged RAG when the embedding call fails', async () => {
      const embedQuery = vi.fn().mockRejectedValue(new Error('embed down'));
      const knowledgeService = withEmbeddingService(embedQuery);
      const assembler = new CoachContextAssembler({
        userContextRepo: mockUserContextRepo,
        memoryRepo: mockMemoryRepo,
        knowledgeService,
      });

      const assembled = await assembler.assemble({
        userId: USER_ID,
        message: 'Can I do bench press with shoulder impingement?',
      });

      expect(mockMemoryRepo.getActiveMemoriesForContext).toHaveBeenCalledWith(
        USER_ID,
        'Can I do bench press with shoulder impingement?',
        undefined,
        null,
      );
      expect(knowledgeService.searchHybrid).toHaveBeenCalled();
      expect(assembled.memories).toHaveLength(1);
    });
  });
});
