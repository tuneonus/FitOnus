/**
 * Centralized Coach Context Assembler.
 * FitOnus Phase 08: Context Engineering — Stage 01.
 *
 * Responsibilities:
 * 1. Coordinates user profile, conversation history, memories, and RAG knowledge.
 * 2. Executes intent-based context routing (Stage 03) to avoid unnecessary DB/vector queries.
 * 3. Enforces cross-context deduplication (Stage 04).
 * 4. Applies unified token envelope budgeting and waterfall shedding (Stage 02).
 * 5. Strictly preserves Phase 07 user consent and sensitive memory protections.
 */

import type { Logger } from '../../../../shared/logging/logger.js';
import { withAiSpan } from '../../../../shared/ai/ai-tracing.js';
import type { QueryEmbedding } from '../../../../shared/ai/query-embedding.js';
import type { HybridChunk, KnowledgeService } from '../../../knowledge/index.js';
import type {
  ConversationRepository,
  KnowledgeContextPayloadItem,
  MemoryRepository,
  UserContextRepository,
} from '../ports.js';
import type { ChatMessageTurn, UserFitnessContext } from '../../domain/coach.types.js';
import {
  applyContextBudget,
  type ContextTokenBudgets,
  type ContextTokenStats,
} from '../../domain/context-budget.js';
import { deduplicateContextMemories } from '../../domain/context-deduplicator.js';
import { routeCoachQueryIntent, type CoachQueryIntent } from '../../domain/intent-router.js';

export interface AssembleContextInput {
  userId: string;
  message: string;
  timezone?: string | null;
  conversationId?: string | null;
  clientMessageId?: string | null;
  clientHistory?: ChatMessageTurn[];
  maxHistoryTokens?: number;
  budgets?: Partial<ContextTokenBudgets>;
  /**
   * Keep the RETRIEVAL_QUERY embedding the RAG step computes for the message (for the semantic response cache), so
   * the question is not embedded twice. Off by default: retrieval then runs exactly as before.
   */
  captureQueryEmbedding?: boolean;
}

export interface AssembledCoachContext {
  context: UserFitnessContext;
  history: ChatMessageTurn[];
  memories: string[];
  knowledge: KnowledgeContextPayloadItem[];
  intent: CoachQueryIntent;
  tokenStats: ContextTokenStats;
  /** The message's query embedding, when `captureQueryEmbedding` was set and RAG retrieval produced one. */
  queryEmbedding?: QueryEmbedding | null;
  /** True when the RAG step ran (and therefore already tried to embed the message). */
  ragAttempted?: boolean;
}

export interface ContextAssemblerDependencies {
  userContextRepo: UserContextRepository;
  conversationRepo?: ConversationRepository;
  memoryRepo?: MemoryRepository;
  knowledgeService?: KnowledgeService;
  logger?: Pick<Logger, 'info' | 'warn'>;
}

export class CoachContextAssembler {
  constructor(private readonly deps: ContextAssemblerDependencies) {}

  async assemble(input: AssembleContextInput): Promise<AssembledCoachContext> {
    const trimmedMessage = input.message.trim();
    const timezone = input.timezone || 'UTC';

    // 1. Intent-Based Routing: classify intent to determine retrieval gates
    const routing = routeCoachQueryIntent(trimmedMessage);

    // 2. Load User Profile and today's local fitness metrics
    const userContext = await this.deps.userContextRepo.getUserFitnessContext(input.userId, timezone);

    // 3. Resolve Conversation History (prioritize client history if provided, else DB)
    let candidateHistory: ChatMessageTurn[] = input.clientHistory ?? [];
    if (candidateHistory.length === 0 && this.deps.conversationRepo && input.conversationId) {
      const pastMessages = await this.deps.conversationRepo.getMessages(
        input.userId,
        input.conversationId,
        15,
      );
      candidateHistory = pastMessages
        .filter((m) => m.id !== input.clientMessageId && m.text && m.text.trim().length > 0)
        .map((m) => ({
          role: m.role as 'user' | 'assistant',
          text: m.text,
        }));
    }

    // 4. Resolve Approved User Memories (only if intent allows and user consented)
    const ragAttempted = Boolean(routing.shouldRetrieveRag && this.deps.knowledgeService);
    let queryEmbedding: QueryEmbedding | null = null;
    let candidateMemories: string[] = [];
    if (routing.shouldRetrieveMemories && this.deps.memoryRepo) {
      // Hybrid memory retrieval (Phase 06): when RAG is about to embed this message anyway, embed it first and share
      // the one vector. Fail-open: on error memories rank by keywords and RAG embeds the message itself, as before.
      if (ragAttempted) {
        try {
          queryEmbedding = (await this.deps.knowledgeService!.embedQuery(trimmedMessage)) ?? null;
        } catch {
          queryEmbedding = null;
        }
      }
      const rawMemories = await this.deps.memoryRepo.getActiveMemoriesForContext(
        input.userId,
        trimmedMessage,
        undefined,
        queryEmbedding,
      );
      // Stage 04: Deduplicate memories against current profile and active goals
      candidateMemories = deduplicateContextMemories(
        rawMemories,
        userContext.profile,
        userContext.activeGoals,
      );
    }

    // 5. Resolve Grounded Knowledge (RAG) — skipped for greetings/metrics
    let candidateKnowledge: KnowledgeContextPayloadItem[] = [];
    if (routing.shouldRetrieveRag && this.deps.knowledgeService) {
      try {
        await withAiSpan('coach.rag.retrieve', { attributes: { intent: routing.intent } }, async (span) => {
          const searchOptions = {
            limit: 3,
            minSimilarity: 0.35,
            ...(queryEmbedding ? { queryEmbedding } : {}),
          };
          let hybridChunks: HybridChunk[];
          if (input.captureQueryEmbedding || queryEmbedding) {
            const searched = await this.deps.knowledgeService!.searchHybridWithEmbedding(
              trimmedMessage,
              searchOptions,
            );
            hybridChunks = searched.chunks;
            queryEmbedding = searched.queryEmbedding;
          } else {
            hybridChunks = await this.deps.knowledgeService!.searchHybrid(trimmedMessage, searchOptions);
          }

          if (hybridChunks.length > 0) {
            const ragContext = this.deps.knowledgeService!.buildRagContext(hybridChunks, {
              maxTokens: 900,
              maxChunks: 3,
              minSimilarity: 0.35,
            });
            span.setAttribute('citationsCount', ragContext.citations.length);
            candidateKnowledge = ragContext.items.map((item) => ({
              documentSlug: item.documentSlug,
              documentTitle: item.documentTitle,
              category: item.category,
              chunkIndex: item.chunkIndex,
              content: item.content,
              citation: item.citation,
            }));
          }
          span.setAttribute('returnedCount', candidateKnowledge.length);
        });
      } catch (err) {
        const errorType = err instanceof Error ? err.name : 'Error';
        // Safe fallback: log without leaking user PII or raw error details, proceed with ungrounded chat
        this.deps.logger?.warn?.(
          `[CoachRAG] Knowledge retrieval failed; falling back to ungrounded coach chat. ErrorType: ${errorType}`,
        );
        candidateKnowledge = [];
      }
    }

    // 6. Global Token Budgeting & Deterministic Waterfall Shedding (Stage 02)
    const budgeted = applyContextBudget(
      trimmedMessage,
      userContext,
      candidateHistory,
      candidateMemories,
      candidateKnowledge,
      {
        ...(input.maxHistoryTokens ? { maxHistoryTokens: input.maxHistoryTokens } : {}),
        ...input.budgets,
      },
    );

    return {
      context: budgeted.context,
      history: budgeted.history,
      memories: budgeted.memories,
      knowledge: budgeted.knowledge,
      intent: routing.intent,
      tokenStats: budgeted.tokenStats,
      ...(input.captureQueryEmbedding ? { queryEmbedding, ragAttempted } : {}),
    };
  }
}
