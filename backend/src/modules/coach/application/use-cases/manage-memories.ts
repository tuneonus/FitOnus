import { AppError } from '../../../../shared/errors/app-error.js';
import type { MemoryRepository } from '../ports.js';
import type {
  MemoryCategory,
  MemoryItem,
  MemoryListResponse,
  MemoryStatus,
} from '../../domain/coach-memory.types.js';
import { approvedMemoryExpiry } from '../../domain/memory-lifecycle.js';
import { isSensitiveHealthContent } from '../../domain/memory-sensitivity.js';

const VALID_CATEGORIES: MemoryCategory[] = [
  'goals',
  'injuries',
  'food',
  'workout',
  'medical',
  'supplements',
  'progress',
  'conversations',
];

export class ManageMemoriesUseCase {
  constructor(
    private readonly memoryRepo: MemoryRepository,
    /**
     * Called after memories are deleted or memory is turned off, so data derived from them (cached coach answers)
     * is erased too. Must not throw.
     */
    private readonly onMemoriesErased?: (userId: string) => Promise<void>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async list(userId: string): Promise<MemoryListResponse> {
    if (!userId?.trim()) {
      throw new AppError('unauthorized', 'UNAUTHENTICATED', 'Authentication is required.');
    }
    return await this.memoryRepo.listMemories(userId);
  }

  async create(
    userId: string,
    input: {
      category: MemoryCategory;
      text: string;
      source?: string;
      sensitive?: boolean;
      status?: MemoryStatus;
    },
  ): Promise<MemoryItem> {
    if (!userId?.trim()) {
      throw new AppError('unauthorized', 'UNAUTHENTICATED', 'Authentication is required.');
    }
    if (!input.text?.trim()) {
      throw new AppError('validation', 'VALIDATION_FAILED', 'Memory text is required.');
    }
    if (!VALID_CATEGORIES.includes(input.category)) {
      throw new AppError('validation', 'VALIDATION_FAILED', `Invalid category: ${input.category}`);
    }

    // Health content is checked on create as on edit: a sensitive memory is flagged and waits for explicit approval,
    // whatever status the client asked for. A client cannot clear the flag by sending `sensitive: false`.
    const sensitive = Boolean(input.sensitive) || isSensitiveHealthContent(input.category, input.text);
    const status: MemoryStatus | undefined = sensitive ? 'pending_approval' : input.status;

    return await this.memoryRepo.createMemory(userId, { ...input, sensitive, status });
  }

  /**
   * Edits a memory's text. The edited text is checked for health content again: a memory that becomes sensitive is
   * flagged, and if it was active it goes back to `pending_approval` until the member approves it explicitly (the
   * same rule as creating a sensitive memory). A sensitive flag is never removed by an edit.
   */
  async update(userId: string, memoryId: string, text: string): Promise<MemoryItem> {
    if (!userId?.trim()) {
      throw new AppError('unauthorized', 'UNAUTHENTICATED', 'Authentication is required.');
    }
    if (!text?.trim()) {
      throw new AppError('validation', 'VALIDATION_FAILED', 'Memory text cannot be empty.');
    }

    const existing = await this.memoryRepo.getMemory(userId, memoryId);
    if (!existing || (existing.status !== 'active' && existing.status !== 'pending_approval')) {
      throw new AppError('not_found', 'NOT_FOUND', 'Memory item not found.');
    }

    const nowSensitive = isSensitiveHealthContent(existing.category, text);
    const sensitive = existing.sensitive || nowSensitive;
    const status: MemoryStatus =
      !existing.sensitive && sensitive && existing.status === 'active' ? 'pending_approval' : existing.status;

    const updated = await this.memoryRepo.updateMemory(userId, memoryId, { text, sensitive, status });
    if (!updated) {
      throw new AppError('not_found', 'NOT_FOUND', 'Memory item not found.');
    }
    return updated;
  }

  async delete(userId: string, memoryId: string): Promise<void> {
    if (!userId?.trim()) {
      throw new AppError('unauthorized', 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const deleted = await this.memoryRepo.deleteMemory(userId, memoryId);
    if (!deleted) {
      throw new AppError('not_found', 'NOT_FOUND', 'Memory item not found.');
    }
    await this.onMemoriesErased?.(userId);
  }

  async approveSuggestion(userId: string, memoryId: string): Promise<MemoryItem> {
    if (!userId?.trim()) {
      throw new AppError('unauthorized', 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const suggestion = await this.memoryRepo.getMemory(userId, memoryId);
    if (!suggestion || suggestion.status !== 'pending_approval') {
      throw new AppError('not_found', 'NOT_FOUND', 'Suggestion not found.');
    }
    // Approval also retires the memory this suggestion supersedes (inside the repository transaction).
    const updated = await this.memoryRepo.approveSuggestion(
      userId,
      memoryId,
      approvedMemoryExpiry(suggestion, this.now()),
    );
    if (!updated) {
      throw new AppError('not_found', 'NOT_FOUND', 'Suggestion not found.');
    }
    return updated;
  }

  async dismissSuggestion(userId: string, memoryId: string): Promise<void> {
    if (!userId?.trim()) {
      throw new AppError('unauthorized', 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const dismissed = await this.memoryRepo.dismissSuggestion(userId, memoryId);
    if (!dismissed) {
      throw new AppError('not_found', 'NOT_FOUND', 'Suggestion not found.');
    }
  }

  async clearAll(userId: string): Promise<void> {
    if (!userId?.trim()) {
      throw new AppError('unauthorized', 'UNAUTHENTICATED', 'Authentication is required.');
    }
    await this.memoryRepo.clearAll(userId);
    await this.onMemoriesErased?.(userId);
  }

  async setMemoryEnabled(userId: string, enabled: boolean): Promise<{ enabled: boolean }> {
    if (!userId?.trim()) {
      throw new AppError('unauthorized', 'UNAUTHENTICATED', 'Authentication is required.');
    }
    await this.memoryRepo.setMemoryEnabled(userId, enabled);
    if (!enabled) await this.onMemoriesErased?.(userId);
    return { enabled };
  }
}
