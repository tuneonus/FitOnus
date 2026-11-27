import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryExtractionWorker } from '../../../src/modules/coach/application/services/memory-extraction-worker.js';
import type {
  ConversationRepository,
  MemoryEmbedder,
  MemoryExtractionJobQueue,
  MemoryExtractor,
  MemoryReference,
  MemoryRepository,
} from '../../../src/modules/coach/application/ports.js';
import type { MemoryExtractionJob } from '../../../src/modules/coach/domain/extraction-job.types.js';

const NOW = new Date('2026-11-27T10:00:00.000Z');
const PENDING_EXPIRY = '2026-12-27T10:00:00.000Z';

describe('MemoryExtractionWorker', () => {
  let mockQueue: MemoryExtractionJobQueue;
  let mockMemoryRepo: MemoryRepository;
  let mockConvoRepo: ConversationRepository;
  let mockExtractor: MemoryExtractor;
  let worker: MemoryExtractionWorker;

  const sampleJob: MemoryExtractionJob = {
    id: 'job-123',
    userId: 'user-1',
    conversationId: 'convo-1',
    messageId: 'msg-1',
    status: 'processing',
    attempts: 0,
    maxAttempts: 3,
    nextAttemptAt: new Date(),
    lastError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => {
    mockQueue = {
      enqueue: vi.fn().mockResolvedValue(undefined),
      claimDue: vi.fn().mockResolvedValue([sampleJob]),
      complete: vi.fn().mockResolvedValue(undefined),
      fail: vi.fn().mockResolvedValue(undefined),
      cancelForUser: vi.fn().mockResolvedValue(undefined),
      isJobCancelled: vi.fn().mockResolvedValue(false),
      pruneOldJobs: vi.fn().mockResolvedValue(0),
    };

    mockMemoryRepo = {
      listMemories: vi.fn(),
      getMemory: vi.fn(),
      createMemory: vi.fn().mockResolvedValue({ id: 'mem-created' }),
      updateMemory: vi.fn(),
      deleteMemory: vi.fn(),
      approveSuggestion: vi.fn(),
      dismissSuggestion: vi.fn(),
      clearAll: vi.fn(),
      isMemoryEnabled: vi.fn().mockResolvedValue(true),
      setMemoryEnabled: vi.fn(),
      getActiveMemoriesForContext: vi.fn().mockResolvedValue(['[FOOD]: Likes oats']),
      getDedupReferences: vi.fn().mockResolvedValue([
        { id: 'mem-oats', category: 'food', text: 'Likes oats', status: 'active' },
        { id: 'mem-broccoli', category: 'food', text: 'Hates broccoli', status: 'dismissed' },
      ]),
      findSimilarMemories: vi.fn().mockResolvedValue([]),
      listMemoriesMissingEmbedding: vi.fn().mockResolvedValue([]),
      saveMemoryEmbedding: vi.fn().mockResolvedValue(false),
      purgeExpiredMemories: vi.fn().mockResolvedValue({ deleted: 0, usersWithExpiredActiveMemories: [] }),
    };

    mockConvoRepo = {
      createConversation: vi.fn(),
      listConversations: vi.fn(),
      getConversation: vi.fn(),
      updateConversation: vi.fn(),
      deleteConversation: vi.fn(),
      addMessage: vi.fn(),
      getMessages: vi
        .fn()
        .mockResolvedValue([
          { id: 'msg-1', role: 'user', text: 'I am allergic to peanuts and want to bench 100kg.' },
        ]),
      setMessageFeedback: vi.fn(),
    };

    mockExtractor = {
      extract: vi.fn().mockResolvedValue([
        {
          category: 'food',
          text: 'Allergic to peanuts',
          confidence: 0.95,
          sensitive: true,
          sourceQuote: 'I am allergic to peanuts',
        },
        {
          category: 'goals',
          text: 'Goal is to bench press 100kg',
          confidence: 0.9,
          sensitive: false,
          sourceQuote: 'want to bench 100kg',
        },
      ]),
    };

    worker = new MemoryExtractionWorker({
      queue: mockQueue,
      memoryRepo: mockMemoryRepo,
      conversationRepo: mockConvoRepo,
      extractor: mockExtractor,
      now: () => NOW,
    });
  });

  it('processes due jobs and creates pending suggestions', async () => {
    const processed = await worker.processBatch(5, 60);

    expect(processed).toBe(1);
    expect(mockQueue.claimDue).toHaveBeenCalledWith(5, 60);
    expect(mockExtractor.extract).toHaveBeenCalledWith(
      'user-1',
      [{ role: 'user', text: 'I am allergic to peanuts and want to bench 100kg.' }],
      ['[FOOD]: Likes oats', '[FOOD]: Hates broccoli'],
    );

    // Rejects sensitive candidates before persistence and creates valid preferences strictly as pending_approval
    expect(mockMemoryRepo.createMemory).toHaveBeenCalledTimes(1);
    expect(mockMemoryRepo.createMemory).toHaveBeenCalledWith('user-1', {
      category: 'goals',
      text: 'Goal is to bench press 100kg',
      source: 'Conversation',
      sensitive: false,
      status: 'pending_approval',
      confidence: 0.9,
      sourceMessageId: 'msg-1',
      sourceConversationId: 'convo-1',
      expiresAt: PENDING_EXPIRY,
      embedding: null,
      supersedesMemoryId: null,
    });

    expect(mockQueue.complete).toHaveBeenCalledWith('job-123');
  });

  it('skips job if user revoked memory consent prior to extraction', async () => {
    vi.mocked(mockMemoryRepo.isMemoryEnabled).mockResolvedValueOnce(false);

    const processed = await worker.processBatch();

    expect(processed).toBe(1);
    expect(mockExtractor.extract).not.toHaveBeenCalled();
    expect(mockMemoryRepo.createMemory).not.toHaveBeenCalled();
    expect(mockQueue.complete).toHaveBeenCalledWith('job-123');
  });

  it('drops candidate if user revoked memory consent while extraction was running', async () => {
    // 1st check: true, 2nd check (after extract): false
    vi.mocked(mockMemoryRepo.isMemoryEnabled).mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    const processed = await worker.processBatch();

    expect(processed).toBe(1);
    expect(mockExtractor.extract).toHaveBeenCalled();
    expect(mockMemoryRepo.createMemory).not.toHaveBeenCalled();
    expect(mockQueue.complete).toHaveBeenCalledWith('job-123');
  });

  it('deduplicates candidate against existing active or dismissed memories', async () => {
    vi.mocked(mockExtractor.extract).mockResolvedValueOnce([
      {
        category: 'food',
        text: 'Likes oats for breakfast', // Overlaps with '[FOOD]: Likes oats'
        confidence: 0.9,
        sensitive: false,
        sourceQuote: 'I like oats',
      },
    ]);

    await worker.processBatch();

    // Duplicate candidate must not be created
    expect(mockMemoryRepo.createMemory).not.toHaveBeenCalled();
    expect(mockQueue.complete).toHaveBeenCalledWith('job-123');
  });

  it('marks job as failed and increments attempts when extractor throws', async () => {
    vi.mocked(mockExtractor.extract).mockRejectedValueOnce(new Error('FastAPI connection timeout'));

    const processed = await worker.processBatch();

    expect(processed).toBe(0);
    expect(mockQueue.fail).toHaveBeenCalledWith('job-123', 'FastAPI connection timeout');
    expect(mockQueue.complete).not.toHaveBeenCalled();
  });
});

describe('MemoryExtractionWorker — Phase 06 dedup, supersession, embeddings and maintenance', () => {
  const job: MemoryExtractionJob = {
    id: 'job-6',
    userId: 'user-6',
    conversationId: 'convo-6',
    messageId: 'msg-6',
    status: 'processing',
    attempts: 0,
    maxAttempts: 3,
    nextAttemptAt: new Date(),
    lastError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const candidate = (
    text: string,
    extra: Partial<{ category: MemoryReference['category']; supersedesQuote: string | null }> = {},
  ) => ({
    category: extra.category ?? ('food' as const),
    text,
    confidence: 0.9,
    sensitive: false,
    sourceQuote: text,
    supersedesQuote: extra.supersedesQuote ?? null,
  });

  let queue: MemoryExtractionJobQueue;
  let repo: MemoryRepository;
  let extractor: MemoryExtractor;
  let embedder: MemoryEmbedder;
  let references: MemoryReference[];
  let createdCount: number;

  const makeWorker = (overrides: Partial<ConstructorParameters<typeof MemoryExtractionWorker>[0]> = {}) =>
    new MemoryExtractionWorker({
      queue,
      memoryRepo: repo,
      conversationRepo: {
        getMessages: vi.fn().mockResolvedValue([{ id: 'msg-6', role: 'user', text: 'hello' }]),
      } as unknown as ConversationRepository,
      extractor,
      now: () => NOW,
      ...overrides,
    });

  beforeEach(() => {
    references = [];
    createdCount = 0;
    queue = {
      enqueue: vi.fn(),
      claimDue: vi.fn().mockResolvedValue([job]),
      complete: vi.fn().mockResolvedValue(undefined),
      fail: vi.fn().mockResolvedValue(undefined),
      cancelForUser: vi.fn(),
      isJobCancelled: vi.fn().mockResolvedValue(false),
      pruneOldJobs: vi.fn().mockResolvedValue(0),
    };
    repo = {
      listMemories: vi.fn(),
      getMemory: vi.fn(),
      createMemory: vi.fn(async () => ({ id: `new-${++createdCount}` }) as never),
      updateMemory: vi.fn(),
      deleteMemory: vi.fn(),
      approveSuggestion: vi.fn(),
      dismissSuggestion: vi.fn(),
      clearAll: vi.fn(),
      isMemoryEnabled: vi.fn().mockResolvedValue(true),
      setMemoryEnabled: vi.fn(),
      getActiveMemoriesForContext: vi.fn().mockResolvedValue([]),
      getDedupReferences: vi.fn(async () => references),
      findSimilarMemories: vi.fn().mockResolvedValue([]),
      listMemoriesMissingEmbedding: vi.fn().mockResolvedValue([]),
      saveMemoryEmbedding: vi.fn().mockResolvedValue(true),
      purgeExpiredMemories: vi.fn().mockResolvedValue({ deleted: 0, usersWithExpiredActiveMemories: [] }),
    };
    extractor = { extract: vi.fn().mockResolvedValue([]) };
    embedder = {
      embedMemories: vi.fn(async (_userId: string, texts: readonly string[]) => ({
        vectors: texts.map((_, i) => [1, i, 0]),
        space: 'gemini-embedding-001:RETRIEVAL_DOCUMENT:768',
      })),
    };
  });

  it('deduplicates against PENDING suggestions, not only active ones', async () => {
    references = [
      { id: 'sug-1', category: 'workout', text: 'Prefers barbell compounds over machines', status: 'pending_approval' },
    ];
    vi.mocked(extractor.extract).mockResolvedValueOnce([
      candidate('Prefers barbell compound lifts over machines', { category: 'workout' }),
    ]);
    await makeWorker().processBatch();
    expect(repo.createMemory).not.toHaveBeenCalled();
  });

  it('deduplicates against every active memory, not only the five used for prompt context', async () => {
    references = Array.from({ length: 8 }, (_, i) => ({
      id: `mem-${i}`,
      category: 'food' as const,
      text: i === 7 ? 'Drinks black coffee before training' : `Unrelated fact number ${i} about meals`,
      status: 'active' as const,
    }));
    vi.mocked(extractor.extract).mockResolvedValueOnce([candidate('Drinks black coffee before every training')]);
    await makeWorker().processBatch();
    expect(repo.createMemory).not.toHaveBeenCalled();
  });

  it('sends at most 50 existing memories to the extractor (Python contract limit)', async () => {
    references = Array.from({ length: 60 }, (_, i) => ({
      id: `mem-${i}`,
      category: 'goals' as const,
      text: `Goal ${i}`,
      status: 'active' as const,
    }));
    await makeWorker().processBatch();
    expect(vi.mocked(extractor.extract).mock.calls[0]![2]).toHaveLength(50);
  });

  it('links a contradicting fact to the ACTIVE memory it supersedes (applied on approval)', async () => {
    references = [{ id: 'mem-vegan', category: 'food', text: 'Follows a strict vegan diet', status: 'active' }];
    vi.mocked(extractor.extract).mockResolvedValueOnce([
      // Shares most words with the old fact: must not be dropped as its duplicate
      candidate('No longer follows a strict vegan diet, eats eggs now', { supersedesQuote: 'Vegan diet' }),
    ]);
    await makeWorker().processBatch();
    expect(repo.createMemory).toHaveBeenCalledWith(
      'user-6',
      expect.objectContaining({ status: 'pending_approval', supersedesMemoryId: 'mem-vegan' }),
    );
  });

  it('replaces a superseded PENDING suggestion and does not deduplicate later candidates against it', async () => {
    references = [{ id: 'sug-3x', category: 'workout', text: 'Trains three days a week', status: 'pending_approval' }];
    vi.mocked(extractor.extract).mockResolvedValueOnce([
      candidate('Trains five days a week', { category: 'workout', supersedesQuote: 'Trains three days a week' }),
    ]);
    await makeWorker().processBatch();
    expect(repo.createMemory).toHaveBeenCalledWith(
      'user-6',
      expect.objectContaining({ text: 'Trains five days a week', supersedesMemoryId: 'sug-3x' }),
    );
  });

  it('skips a "superseding" candidate that only restates the memory it names', async () => {
    references = [{ id: 'mem-1', category: 'food', text: 'Eats eggs', status: 'active' }];
    vi.mocked(extractor.extract).mockResolvedValueOnce([candidate('Eats eggs.', { supersedesQuote: 'Eats eggs' })]);
    await makeWorker().processBatch();
    expect(repo.createMemory).not.toHaveBeenCalled();
  });

  it('ignores a supersedes quote that matches no memory (stored without a link)', async () => {
    vi.mocked(extractor.extract).mockResolvedValueOnce([
      candidate('Drinks green tea daily', { supersedesQuote: 'Something never stored' }),
    ]);
    await makeWorker().processBatch();
    expect(repo.createMemory).toHaveBeenCalledWith('user-6', expect.objectContaining({ supersedesMemoryId: null }));
  });

  it('drops a candidate whose embedding is a near-duplicate of a stored memory (vector dedup)', async () => {
    vi.mocked(repo.findSimilarMemories).mockResolvedValueOnce([
      { id: 'mem-tamil', status: 'active', similarity: 0.95 },
    ]);
    vi.mocked(extractor.extract).mockResolvedValueOnce([candidate('Avoids eating eggs')]);
    await makeWorker({ embedder }).processBatch();
    expect(repo.findSimilarMemories).toHaveBeenCalledWith(
      'user-6',
      { vector: [1, 0, 0], space: 'gemini-embedding-001:RETRIEVAL_DOCUMENT:768' },
      { minSimilarity: 0.92, excludeIds: [], limit: 1 },
    );
    expect(repo.createMemory).not.toHaveBeenCalled();
  });

  it('excludes the superseded memory from vector dedup and stores the candidate embedding', async () => {
    references = [{ id: 'mem-vegan', category: 'food', text: 'Follows a vegan diet', status: 'active' }];
    vi.mocked(extractor.extract).mockResolvedValueOnce([
      candidate('Eats eggs and dairy now', { supersedesQuote: 'Follows a vegan diet' }),
    ]);
    await makeWorker({ embedder }).processBatch();
    expect(vi.mocked(repo.findSimilarMemories).mock.calls[0]![2]).toMatchObject({ excludeIds: ['mem-vegan'] });
    expect(repo.createMemory).toHaveBeenCalledWith(
      'user-6',
      expect.objectContaining({
        embedding: { vector: [1, 0, 0], space: 'gemini-embedding-001:RETRIEVAL_DOCUMENT:768' },
        supersedesMemoryId: 'mem-vegan',
      }),
    );
  });

  it('deduplicates near-identical candidates within one extraction batch by embedding', async () => {
    vi.mocked(embedder.embedMemories).mockResolvedValueOnce({
      vectors: [
        [1, 0, 0],
        [0.99, 0.01, 0],
      ],
      space: 'gemini-embedding-001:RETRIEVAL_DOCUMENT:768',
    });
    vi.mocked(extractor.extract).mockResolvedValueOnce([
      candidate('Prefers training in the early morning'),
      candidate('Likes working out at dawn'),
    ]);
    await makeWorker({ embedder }).processBatch();
    expect(repo.createMemory).toHaveBeenCalledTimes(1);
  });

  it('falls back to lexical dedup when embedding fails, and never embeds rejected sensitive candidates', async () => {
    vi.mocked(embedder.embedMemories).mockRejectedValueOnce(new Error('embed down'));
    vi.mocked(extractor.extract).mockResolvedValueOnce([
      candidate('Has knee pain when squatting', { category: 'workout' }),
      candidate('Prefers oat milk in coffee'),
    ]);
    await makeWorker({ embedder }).processBatch();
    expect(embedder.embedMemories).toHaveBeenCalledWith('user-6', ['Prefers oat milk in coffee']);
    expect(repo.createMemory).toHaveBeenCalledTimes(1);
    expect(repo.createMemory).toHaveBeenCalledWith('user-6', expect.objectContaining({ embedding: null }));
    expect(queue.complete).toHaveBeenCalledWith('job-6');
  });

  it('does not embed anything when consent was revoked during extraction', async () => {
    vi.mocked(repo.isMemoryEnabled).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    vi.mocked(extractor.extract).mockResolvedValueOnce([candidate('Prefers oat milk')]);
    await makeWorker({ embedder }).processBatch();
    expect(embedder.embedMemories).not.toHaveBeenCalled();
    expect(repo.createMemory).not.toHaveBeenCalled();
  });

  describe('maintenance', () => {
    it('purges expired memories, erases derived cache per affected member, prunes jobs and backfills embeddings', async () => {
      vi.mocked(repo.purgeExpiredMemories).mockResolvedValueOnce({
        deleted: 3,
        usersWithExpiredActiveMemories: ['user-a', 'user-b'],
      });
      vi.mocked(queue.pruneOldJobs).mockResolvedValueOnce(4);
      vi.mocked(repo.listMemoriesMissingEmbedding).mockResolvedValueOnce([
        { id: 'm1', userId: 'user-a', text: 'one' },
        { id: 'm2', userId: 'user-b', text: 'two' },
        { id: 'm3', userId: 'user-a', text: 'three' },
      ]);
      const onMemoriesErased = vi.fn().mockResolvedValue(undefined);

      const result = await makeWorker({ embedder, onMemoriesErased }).runMaintenance();

      expect(result).toEqual({ purged: 3, prunedJobs: 4, embedded: 3 });
      expect(onMemoriesErased.mock.calls).toEqual([['user-a'], ['user-b']]);
      // One embedding call per member, never mixing members' texts
      expect(embedder.embedMemories).toHaveBeenCalledWith('user-a', ['one', 'three']);
      expect(embedder.embedMemories).toHaveBeenCalledWith('user-b', ['two']);
      expect(repo.saveMemoryEmbedding).toHaveBeenCalledWith('user-a', 'm3', 'three', {
        vector: [1, 1, 0],
        space: 'gemini-embedding-001:RETRIEVAL_DOCUMENT:768',
      });
    });

    it('keeps going when one step fails and logs without memory text', async () => {
      const warn = vi.fn();
      vi.mocked(repo.purgeExpiredMemories).mockRejectedValueOnce(new Error('db down'));
      vi.mocked(repo.listMemoriesMissingEmbedding).mockResolvedValueOnce([
        { id: 'm1', userId: 'user-a', text: 'secret preference text' },
      ]);
      vi.mocked(embedder.embedMemories).mockRejectedValueOnce(new Error('quota'));

      const result = await makeWorker({ embedder, logger: { info: vi.fn(), warn } }).runMaintenance();

      expect(result).toEqual({ purged: 0, prunedJobs: 0, embedded: 0 });
      expect(queue.pruneOldJobs).toHaveBeenCalled();
      expect(warn.mock.calls.flat().join(' ')).not.toContain('secret preference text');
    });

    it('runs at most once per maintenance interval from the drain loop', async () => {
      let nowMs = NOW.getTime();
      vi.mocked(queue.claimDue).mockResolvedValue([]);
      const worker = makeWorker({ now: () => new Date(nowMs), maintenanceIntervalMs: 60_000 });

      await worker.drain();
      await worker.drain();
      expect(repo.purgeExpiredMemories).toHaveBeenCalledTimes(1);

      nowMs += 60_000;
      await worker.drain();
      expect(repo.purgeExpiredMemories).toHaveBeenCalledTimes(2);
    });
  });
});
