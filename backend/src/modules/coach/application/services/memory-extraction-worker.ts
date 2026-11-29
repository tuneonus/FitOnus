import { sanitizeErrorText, type Logger } from '../../../../shared/logging/logger.js';
import { cosineSimilarity } from '../../../../shared/ai/vector.js';
import type {
  ChatMessageTurn,
  ConversationRepository,
  ExtractedCandidate,
  MemoryEmbedder,
  MemoryEmbedding,
  MemoryExtractionJobQueue,
  MemoryExtractor,
  MemoryReference,
  MemoryRepository,
} from '../ports.js';
import type { MemoryExtractionJob } from '../../domain/extraction-job.types.js';
import {
  MAX_EXTRACTOR_REFERENCE_MEMORIES,
  MEMORY_DUPLICATE_SIMILARITY,
  isLexicalDuplicate,
  normalizeMemoryText,
  pendingSuggestionExpiry,
  resolveSupersedeTarget,
} from '../../domain/memory-lifecycle.js';
import { isSensitiveHealthContent } from '../../domain/memory-sensitivity.js';

export { isSensitiveHealthContent };

export interface MemoryExtractionWorkerDeps {
  queue: MemoryExtractionJobQueue;
  memoryRepo: MemoryRepository;
  conversationRepo: ConversationRepository;
  extractor: MemoryExtractor;
  /** Memory embeddings (vector deduplication, hybrid retrieval). Omitted: lexical deduplication only. */
  embedder?: MemoryEmbedder;
  /** Called for each member whose active memories expired, to erase data derived from them. Must not throw. */
  onMemoriesErased?: (userId: string) => Promise<void>;
  logger?: Pick<Logger, 'info' | 'warn'>;
  intervalMs?: number;
  batchSize?: number;
  leaseSeconds?: number;
  maxBatchesPerDrain?: number;
  /** Minimum time between maintenance passes (expiry cleanup, job pruning, embedding backfill). Default 10 min. */
  maintenanceIntervalMs?: number;
  /** Memories embedded per maintenance pass. Default 20. */
  embeddingBackfillLimit?: number;
  enabled?: boolean;
  now?: () => Date;
}

export interface MemoryMaintenanceResult {
  purged: number;
  prunedJobs: number;
  embedded: number;
}

export class MemoryExtractionWorker {
  private readonly enabled: boolean;
  private readonly batchSize: number;
  private readonly leaseSeconds: number;
  private readonly intervalMs: number;
  private readonly maxBatches: number;
  private readonly maintenanceIntervalMs: number;
  private readonly embeddingBackfillLimit: number;
  private readonly now: () => Date;
  private lastMaintenanceAt = Number.NEGATIVE_INFINITY;
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<number> | null = null;
  private rerun = false;

  constructor(private readonly deps: MemoryExtractionWorkerDeps) {
    this.enabled = deps.enabled ?? true;
    this.batchSize = deps.batchSize ?? 5;
    this.leaseSeconds = deps.leaseSeconds ?? 60;
    this.intervalMs = deps.intervalMs ?? 15_000;
    this.maxBatches = deps.maxBatchesPerDrain ?? 5;
    this.maintenanceIntervalMs = deps.maintenanceIntervalMs ?? 10 * 60_000;
    this.embeddingBackfillLimit = deps.embeddingBackfillLimit ?? 20;
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * Starts the periodic extraction loop.
   */
  start(): void {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => this.kick(), this.intervalMs);
    this.timer.unref();
    this.kick();
  }

  /**
   * Stops the background loop and gracefully awaits any in-flight batch.
   */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.rerun = false;
    await this.inFlight?.catch(() => undefined);
  }

  /**
   * Non-blocking kick: starts a drain pass in background.
   */
  kick(): void {
    if (!this.enabled) return;
    void this.drain().catch((err: unknown) => {
      this.deps.logger?.warn?.(
        `[MemoryExtractionWorker] Background drain pass failed: ${sanitizeErrorText(err)}`,
      );
    });
  }

  /**
   * Processes due jobs until none are left or maxBatches is reached, then runs maintenance when it is due.
   */
  drain(): Promise<number> {
    if (this.inFlight) {
      this.rerun = true;
      return this.inFlight;
    }
    const run = this.runBatches().finally(() => {
      this.inFlight = null;
      if (this.rerun) {
        this.rerun = false;
        this.kick();
      }
    });
    this.inFlight = run;
    return run;
  }

  private async runBatches(): Promise<number> {
    let totalProcessed = 0;
    for (let batch = 0; batch < this.maxBatches; batch++) {
      const count = await this.processBatch(this.batchSize, this.leaseSeconds);
      totalProcessed += count;
      if (count < this.batchSize) break;
    }
    const nowMs = this.now().getTime();
    if (nowMs - this.lastMaintenanceAt >= this.maintenanceIntervalMs) {
      this.lastMaintenanceAt = nowMs;
      await this.runMaintenance();
    }
    return totalProcessed;
  }

  /**
   * Background memory hygiene. Each step is independent and fail-open (a failing step is logged without text):
   * 1. Deletes expired memories/suggestions and dismissed/superseded rows past retention; erases cached answers of
   *    members who lost an active memory.
   * 2. Prunes finished extraction jobs (`pruneOldJobs`).
   * 3. Embeds memories that have no embedding yet (manual creates, edits, pre-Phase 06 rows), consenting members only.
   */
  async runMaintenance(): Promise<MemoryMaintenanceResult> {
    const result: MemoryMaintenanceResult = { purged: 0, prunedJobs: 0, embedded: 0 };

    try {
      const purge = await this.deps.memoryRepo.purgeExpiredMemories();
      result.purged = purge.deleted;
      for (const userId of purge.usersWithExpiredActiveMemories) {
        await this.deps.onMemoriesErased?.(userId).catch(() => undefined);
      }
    } catch (err) {
      this.warnStep('expiry cleanup', err);
    }

    try {
      result.prunedJobs = await this.deps.queue.pruneOldJobs();
    } catch (err) {
      this.warnStep('job pruning', err);
    }

    if (this.deps.embedder) {
      try {
        result.embedded = await this.backfillEmbeddings(this.deps.embedder);
      } catch (err) {
        this.warnStep('embedding backfill', err);
      }
    }

    if (result.purged > 0 || result.prunedJobs > 0 || result.embedded > 0) {
      this.deps.logger?.info?.(
        `[MemoryExtractionWorker] Maintenance: purged=${result.purged} prunedJobs=${result.prunedJobs} embedded=${result.embedded}`,
      );
    }
    return result;
  }

  private async backfillEmbeddings(embedder: MemoryEmbedder): Promise<number> {
    const missing = await this.deps.memoryRepo.listMemoriesMissingEmbedding(this.embeddingBackfillLimit);
    const byUser = new Map<string, typeof missing>();
    for (const row of missing) {
      const list = byUser.get(row.userId) ?? [];
      list.push(row);
      byUser.set(row.userId, list);
    }

    let embedded = 0;
    for (const [userId, rows] of byUser) {
      try {
        const { vectors, space } = await embedder.embedMemories(
          userId,
          rows.map((r) => r.text),
        );
        for (let i = 0; i < rows.length; i++) {
          const vector = vectors[i];
          if (!vector) continue;
          const saved = await this.deps.memoryRepo.saveMemoryEmbedding(userId, rows[i]!.id, rows[i]!.text, {
            vector,
            space,
          });
          if (saved) embedded++;
        }
      } catch (err) {
        this.warnStep('embedding backfill (member batch)', err);
      }
    }
    return embedded;
  }

  private warnStep(step: string, err: unknown): void {
    this.deps.logger?.warn?.(`[MemoryExtractionWorker] Maintenance ${step} failed: ${sanitizeErrorText(err)}`);
  }

  /**
   * Processes a single batch of due memory extraction jobs using lease-based concurrency.
   * Returns the count of jobs successfully processed.
   */
  async processBatch(batchSize = 5, leaseSeconds = 60): Promise<number> {
    const jobs = await this.deps.queue.claimDue(batchSize, leaseSeconds);
    if (jobs.length === 0) return 0;

    let processedCount = 0;

    for (const job of jobs) {
      try {
        await this.processJob(job);
        await this.deps.queue.complete(job.id);
        processedCount++;
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        this.deps.logger?.warn?.(
          `[MemoryExtractionWorker] Job ${job.id} failed (attempt ${job.attempts + 1}/${job.maxAttempts})`,
        );
        // Sanitize error string to never leak message or private text into logs/database
        const safeError = errorMsg.slice(0, 200).replace(/[^\w\s:.-]/g, '');
        await this.deps.queue.fail(job.id, safeError);
      }
    }

    return processedCount;
  }

  private async processJob(job: MemoryExtractionJob): Promise<void> {
    // 1. Consent pre-check: If user has revoked consent, cancel job immediately
    const consented = await this.deps.memoryRepo.isMemoryEnabled(job.userId);
    if (!consented) {
      this.deps.logger?.info?.(`[MemoryExtractionWorker] Memory consent revoked; skipping job ${job.id}.`);
      return;
    }

    // 2. Fetch recent conversation messages
    const pastMessages = await this.deps.conversationRepo.getMessages(job.userId, job.conversationId, 6);
    if (pastMessages.length === 0) return;

    const turns: ChatMessageTurn[] = pastMessages
      .filter((m) => m.text && m.text.trim().length > 0)
      .map((m) => ({
        role: m.role as 'user' | 'assistant',
        text: m.text,
      }));

    // 3. Everything a new fact may duplicate or replace: active memories, pending suggestions, recent dismissals
    const references = await this.deps.memoryRepo.getDedupReferences(job.userId);
    const extractorReferences = references
      .slice(0, MAX_EXTRACTOR_REFERENCE_MEMORIES)
      .map((r) => `[${r.category.toUpperCase()}]: ${r.text}`);

    // 4. Call Python extraction endpoint
    const candidates = await this.deps.extractor.extract(job.userId, turns, extractorReferences);

    // 5. Consent recheck BEFORE persisting (prevents race conditions if user revoked while LLM ran)
    const stillConsented = await this.deps.memoryRepo.isMemoryEnabled(job.userId);
    if (!stillConsented) return;

    // 6. In-flight cancellation re-check: if clearAll or revocation cancelled the job while LLM ran, abort!
    const isCancelled = await this.deps.queue.isJobCancelled(job.id);
    if (isCancelled) {
      this.deps.logger?.info?.(
        `[MemoryExtractionWorker] Job ${job.id} was cancelled in-flight; discarding extraction results.`,
      );
      return;
    }

    // 7. Safety gate: never store medical diagnoses, injuries, symptoms or allergies automatically
    const safe = candidates.filter((cand) => {
      if (cand.sensitive || isSensitiveHealthContent(cand.category, cand.text, cand.sourceQuote)) {
        this.deps.logger?.info?.(
          `[MemoryExtractionWorker] Rejected sensitive health memory candidate (${cand.category}) for job ${job.id}.`,
        );
        return false;
      }
      return normalizeMemoryText(cand.text).length >= 3;
    });
    if (safe.length === 0) return;

    // 8. Embed the surviving candidates in one call (fail-open: lexical deduplication still applies)
    const embeddings = await this.embedCandidates(job.userId, safe);

    // 9. Deduplicate, resolve supersession, persist strictly as 'pending_approval'
    const known: MemoryReference[] = [...references];
    const acceptedVectors: number[][] = [];
    const expiresAt = pendingSuggestionExpiry(this.now()).toISOString();

    for (let i = 0; i < safe.length; i++) {
      const cand = safe[i]!;
      const embedding = embeddings?.[i] ?? null;

      const target = resolveSupersedeTarget(cand.supersedesQuote, cand.category, known);
      const restatesTarget =
        target !== null && normalizeMemoryText(target.text) === normalizeMemoryText(cand.text);
      if (restatesTarget) continue;

      // The fact being replaced naturally shares words/meaning with its replacement: never a duplicate of it.
      const others = target ? known.filter((k) => k.id !== target.id) : known;
      if (others.some((k) => isLexicalDuplicate(cand.text, k.text))) continue;

      if (embedding) {
        if (acceptedVectors.some((v) => cosineSimilarity(v, embedding.vector) >= MEMORY_DUPLICATE_SIMILARITY)) {
          continue;
        }
        const similar = await this.deps.memoryRepo.findSimilarMemories(job.userId, embedding, {
          minSimilarity: MEMORY_DUPLICATE_SIMILARITY,
          excludeIds: target ? [target.id] : [],
          limit: 1,
        });
        if (similar.length > 0) continue;
      }

      // Persist strictly as 'pending_approval' — NEVER active without explicit user approval!
      const created = await this.deps.memoryRepo.createMemory(job.userId, {
        category: cand.category,
        text: cand.text,
        source: 'Conversation',
        sensitive: false,
        status: 'pending_approval',
        confidence: cand.confidence,
        sourceMessageId: job.messageId,
        sourceConversationId: job.conversationId,
        expiresAt,
        embedding,
        supersedesMemoryId: target?.id ?? null,
      });

      if (target?.status === 'pending_approval') {
        const replaced = known.indexOf(target);
        if (replaced >= 0) known.splice(replaced, 1);
      }
      known.push({ id: created.id, category: cand.category, text: cand.text, status: 'pending_approval' });
      if (embedding) acceptedVectors.push([...embedding.vector]);
    }
  }

  private async embedCandidates(
    userId: string,
    candidates: readonly ExtractedCandidate[],
  ): Promise<(MemoryEmbedding | null)[] | null> {
    if (!this.deps.embedder) return null;
    try {
      const { vectors, space } = await this.deps.embedder.embedMemories(
        userId,
        candidates.map((c) => c.text),
      );
      return candidates.map((_, i) => (vectors[i] ? { vector: vectors[i], space } : null));
    } catch (err) {
      this.deps.logger?.warn?.(
        `[MemoryExtractionWorker] Candidate embedding failed; using lexical deduplication only: ${sanitizeErrorText(err)}`,
      );
      return null;
    }
  }
}
