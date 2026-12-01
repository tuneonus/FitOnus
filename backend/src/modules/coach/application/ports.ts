import type {
  ChatMessageTurn,
  CoachResponse,
  CoachInsightsResponse,
  KnowledgeContextPayloadItem,
  UserFitnessContext,
} from '../domain/coach.types.js';

export type { ChatMessageTurn, KnowledgeContextPayloadItem };
import type {
  ConversationSummary,
  ConversationDetail,
  StoredChatMessage,
} from '../domain/coach-history.types.js';
import type {
  MemoryCategory,
  MemoryItem,
  MemoryListResponse,
  MemoryStatus,
} from '../domain/coach-memory.types.js';
import type { MemoryExtractionJob } from '../domain/extraction-job.types.js';
import type { MemoryReference } from '../domain/memory-lifecycle.js';
import type { QueryEmbedding } from '../../../shared/ai/query-embedding.js';

export type { MemoryReference };

export interface UserContextRepository {
  getUserFitnessContext(userId: string, timezone?: string): Promise<UserFitnessContext>;
}

export interface CoachChatService {
  generateCoachResponse(
    message: string,
    context: UserFitnessContext,
    history?: ChatMessageTurn[],
    memories?: string[],
    knowledge?: KnowledgeContextPayloadItem[],
  ): Promise<CoachResponse>;
}

export interface CoachInsightsService {
  generateInsights(context: UserFitnessContext, lang?: string): Promise<CoachInsightsResponse>;
}

/** Turns a spoken audio clip into text. Implemented by `PythonSpeechTranscriber` (the Python AI backend). */
export interface SpeechTranscriber {
  /** `userId` is the authenticated caller (from the server-side session, never from the request body). */
  transcribe(
    userId: string,
    audio: { mimeType: string; base64: string },
  ): Promise<{ transcript: string; detectedLanguage: string }>;
}

/**
 * Wakes the AI backend ahead of a user's first AI request (a host that sleeps when idle would otherwise fail
 * that request). Implemented by `AiBackendWarmer`. Resolves true when the backend is awake; never throws.
 */
export interface AiBackendWarmUp {
  warmUp(): Promise<boolean>;
}

export interface GeminiService extends CoachChatService, CoachInsightsService {}

export interface ConversationRepository {
  createConversation(userId: string, title: string, preview?: string): Promise<ConversationSummary>;
  listConversations(
    userId: string,
    limit: number,
    offset: number,
  ): Promise<{ conversations: ConversationSummary[]; total: number }>;
  getConversation(userId: string, conversationId: string): Promise<ConversationDetail | null>;
  updateConversation(
    userId: string,
    conversationId: string,
    updates: { title?: string; preview?: string },
  ): Promise<ConversationSummary | null>;
  deleteConversation(userId: string, conversationId: string): Promise<boolean>;
  /**
   * Stores (or idempotently re-stores) a message of `userId` in one of their own conversations.
   * Never modifies a row owned by another user, conversation or role. Throws `not_found` when the
   * conversation is not the caller's and `conflict` when `message.id` is already taken by another row.
   */
  addMessage(userId: string, conversationId: string, message: StoredChatMessage): Promise<void>;
  getMessages(userId: string, conversationId: string, limit?: number): Promise<StoredChatMessage[]>;
  setMessageFeedback(
    userId: string,
    messageId: string,
    feedback: 'like' | 'dislike' | 'none',
  ): Promise<boolean>;
}

/** A memory's document embedding and the vector space it belongs to (`model:RETRIEVAL_DOCUMENT:768`). */
export interface MemoryEmbedding {
  vector: readonly number[];
  space: string;
}

export interface SimilarMemory {
  id: string;
  status: MemoryStatus;
  similarity: number;
}

/** A memory that still needs an embedding (manual creates, edits and rows from before Phase 06). */
export interface MemoryMissingEmbedding {
  id: string;
  userId: string;
  text: string;
}

export interface MemoryPurgeResult {
  deleted: number;
  /** Members who lost at least one ACTIVE memory (the coach's context for them changed). */
  usersWithExpiredActiveMemories: string[];
}

export interface MemoryRepository {
  listMemories(userId: string): Promise<MemoryListResponse>;
  getMemory(userId: string, memoryId: string): Promise<MemoryItem | null>;
  /**
   * Inserts a memory. When `supersedesMemoryId` names one of the member's pending suggestions, that suggestion is
   * retired (status `superseded`) in the same transaction; an active memory it names is replaced only on approval.
   */
  createMemory(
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
  ): Promise<MemoryItem>;
  /** Edits an active memory or pending suggestion. Clears its embedding (it no longer matches the text). */
  updateMemory(
    userId: string,
    memoryId: string,
    changes: { text: string; sensitive: boolean; status: MemoryStatus },
  ): Promise<MemoryItem | null>;
  deleteMemory(userId: string, memoryId: string): Promise<boolean>;
  /**
   * Activates an unexpired pending suggestion and sets its expiry. If it supersedes an active memory of the same
   * member, that memory becomes `superseded` (linked by `superseded_by_id`) in the same transaction.
   */
  approveSuggestion(userId: string, memoryId: string, expiresAt: Date | null): Promise<MemoryItem | null>;
  dismissSuggestion(userId: string, memoryId: string): Promise<boolean>;
  clearAll(userId: string): Promise<void>;
  isMemoryEnabled(userId: string): Promise<boolean>;
  setMemoryEnabled(userId: string, enabled: boolean): Promise<void>;
  /**
   * Approved memories for the coach prompt, ranked by intent, keywords and (when a query embedding from the same
   * model is given) cosine similarity to the message.
   */
  getActiveMemoriesForContext(
    userId: string,
    queryText?: string,
    maxTokens?: number,
    queryEmbedding?: QueryEmbedding | null,
  ): Promise<string[]>;
  /** Every unexpired active memory and pending suggestion, plus recently dismissed ones (active first). */
  getDedupReferences(userId: string): Promise<MemoryReference[]>;
  /** The member's memories whose embedding is at least `minSimilarity` to `embedding`, most similar first. */
  findSimilarMemories(
    userId: string,
    embedding: MemoryEmbedding,
    options: { minSimilarity: number; excludeIds?: readonly string[]; limit?: number },
  ): Promise<SimilarMemory[]>;
  /** Active/pending memories of consenting members that have no embedding yet, oldest change first. */
  listMemoriesMissingEmbedding(limit: number): Promise<MemoryMissingEmbedding[]>;
  /** Stores an embedding only if the memory still has exactly `expectedText` and no embedding. */
  saveMemoryEmbedding(
    userId: string,
    memoryId: string,
    expectedText: string,
    embedding: MemoryEmbedding,
  ): Promise<boolean>;
  /** Deletes expired memories and suggestions and dismissed/superseded rows past retention (bounded per call). */
  purgeExpiredMemories(limit?: number): Promise<MemoryPurgeResult>;
}

/** Embeds memory texts as RETRIEVAL_DOCUMENT vectors (one per text, same order). */
export interface MemoryEmbedder {
  embedMemories(
    userId: string,
    texts: readonly string[],
  ): Promise<{ vectors: number[][]; space: string }>;
}

export interface ExtractedCandidate {
  category: MemoryCategory;
  text: string;
  confidence: number;
  sensitive: boolean;
  sourceQuote: string;
  supersedesQuote?: string | null;
}

export interface MemoryExtractor {
  extract(
    userId: string,
    turns: ChatMessageTurn[],
    existingMemories: string[],
  ): Promise<ExtractedCandidate[]>;
}

export interface MemoryExtractionJobQueue {
  enqueue(userId: string, conversationId: string, messageId: string): Promise<void>;
  claimDue(limit: number, leaseSeconds: number): Promise<MemoryExtractionJob[]>;
  complete(jobId: string): Promise<void>;
  fail(jobId: string, error: string): Promise<void>;
  cancelForUser(userId: string): Promise<void>;
  isJobCancelled(jobId: string): Promise<boolean>;
  pruneOldJobs(olderThanDays?: number): Promise<number>;
}
