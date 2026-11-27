import { z } from 'zod';
import type { QueryEmbedding } from '../../../../shared/ai/query-embedding.js';
import type {
  SemanticCache,
  SemanticCacheFeature,
  SemanticCacheStoreTicket,
} from '../../../../shared/ai/semantic-cache/semantic-cache.types.js';
import type { CoachResponse } from '../../domain/coach.types.js';
import { redactUnsafeStreamText } from '../../domain/coach-stream.types.js';
import {
  coachExactMatchMaterial,
  evaluateCoachCacheRequest,
  evaluateCoachCacheResponse,
} from '../../domain/semantic-cache-policy.js';
import type { AssembledCoachContext } from './context-assembler.js';

/**
 * The part of a coach answer that is cached: plain text plus its references. Never the conversation id (that
 * belongs to the request), never blocks, tool calls or a medical note (such answers are not cacheable at all).
 */
const cachedCoachAnswerSchema = z
  .object({
    text: z.string().min(1).max(20_000),
    followUps: z.array(z.string().max(500)).max(10).optional(),
    sources: z.array(z.string().max(500)).max(20).optional(),
    medicalNote: z.literal(false).optional(),
    citations: z
      .array(
        z.object({
          documentSlug: z.string().max(120),
          documentTitle: z.string().max(255),
          category: z.string().max(50).optional(),
          chunkIndex: z.number().int().nonnegative().optional(),
          citation: z.string().max(500).optional(),
        }),
      )
      .max(10)
      .optional(),
  })
  .strict();

type CachedCoachAnswer = z.infer<typeof cachedCoachAnswerSchema>;

export function toCachedCoachAnswer(response: CoachResponse): CachedCoachAnswer {
  return {
    text: response.text,
    ...(response.followUps ? { followUps: response.followUps } : {}),
    ...(response.sources ? { sources: response.sources } : {}),
    ...(response.medicalNote === false ? { medicalNote: false as const } : {}),
    ...(response.citations && response.citations.length > 0
      ? {
          citations: response.citations.map((c) => ({
            documentSlug: c.documentSlug,
            documentTitle: c.documentTitle,
            ...(c.category !== undefined ? { category: c.category } : {}),
            ...(c.chunkIndex !== undefined ? { chunkIndex: c.chunkIndex } : {}),
            ...(c.citation !== undefined ? { citation: c.citation } : {}),
          })),
        }
      : {}),
  };
}

/** Validates a decrypted cached value; anything unexpected is rejected (and the entry dropped by the cache). */
export function parseCachedCoachAnswer(value: unknown): CoachResponse | null {
  const parsed = cachedCoachAnswerSchema.safeParse(value);
  if (!parsed.success) return null;
  // Defense in depth: the same redaction streamed text gets, re-applied on the way out.
  return { ...parsed.data, text: redactUnsafeStreamText(parsed.data.text) };
}

/** Usage of the generation an answer came from (provider-reported). */
export interface CoachGenerationUsage {
  readonly model: string;
  readonly isFallback: boolean;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens: number;
  readonly thinkingTokens: number;
}

export type CoachCacheLookup =
  | { readonly kind: 'hit'; readonly response: CoachResponse; readonly model: string }
  | { readonly kind: 'miss'; readonly ticket: SemanticCacheStoreTicket }
  | { readonly kind: 'skip' };

export interface CoachSemanticCacheDeps {
  readonly cache: SemanticCache;
  /** The model an answer would be generated with right now (admin console primary model for coach chat). */
  readonly resolveGenerationModel: () => Promise<string>;
  /** Embeds the message when the RAG step did not run (no knowledge service). */
  readonly embedQuery?: ((text: string) => Promise<QueryEmbedding>) | undefined;
}

/**
 * Applies the coach's caching policy around the shared semantic cache. Used by both coach use cases, always INSIDE
 * the AI usage gate, so authentication, the feature flag, the burst limiter and the daily quota apply to cache
 * hits exactly as they do to model calls. Never throws.
 */
export class CoachSemanticCache {
  constructor(private readonly deps: CoachSemanticCacheDeps) {}

  /**
   * Message-level gate, before the context is loaded. True means "eligible so far: capture the query embedding".
   * Records the bypass reason when false.
   */
  shouldAttempt(feature: SemanticCacheFeature, userId: string, message: string): boolean {
    const { cache } = this.deps;
    if (!cache.isEnabled()) return false;
    if (!cache.inRollout(userId)) {
      cache.recordBypass(feature, 'rollout_excluded');
      return false;
    }
    const decision = evaluateCoachCacheRequest(message);
    if (!decision.eligible) {
      cache.recordBypass(feature, decision.reason);
      return false;
    }
    return true;
  }

  /** Context-level checks, then the semantic lookup. */
  async lookup(input: {
    feature: SemanticCacheFeature;
    userId: string;
    message: string;
    timezone?: string | null | undefined;
    assembled: AssembledCoachContext;
  }): Promise<CoachCacheLookup> {
    const { cache } = this.deps;
    try {
      // A follow-up ("and the second one?") means something only together with the turns before it.
      if (input.assembled.history.length > 0) {
        cache.recordBypass(input.feature, 'has_history');
        return { kind: 'skip' };
      }

      let embedding = input.assembled.queryEmbedding ?? null;
      let computedForCache = false;
      if (!embedding && !input.assembled.ragAttempted && this.deps.embedQuery) {
        try {
          embedding = await this.deps.embedQuery(input.message);
          computedForCache = true;
        } catch {
          embedding = null;
        }
      }
      // RAG already tried and failed to embed this message: do not try a second time on the request path.
      if (!embedding) {
        cache.recordBypass(input.feature, 'embedding_unavailable');
        return { kind: 'skip' };
      }

      const generationModel = await this.deps.resolveGenerationModel();
      const result = await cache.lookup(
        {
          userId: input.userId,
          feature: input.feature,
          generationModel,
          exactMatchMaterial: coachExactMatchMaterial({
            message: input.message,
            context: input.assembled.context,
            memories: input.assembled.memories,
            timezone: input.timezone,
          }),
          embedding,
          embeddingComputedForCache: computedForCache,
        },
        parseCachedCoachAnswer,
      );
      if (result.kind === 'hit') {
        return { kind: 'hit', response: result.value, model: result.usage?.model ?? generationModel };
      }
      if (result.kind === 'miss') return { kind: 'miss', ticket: result.ticket };
      return { kind: 'skip' };
    } catch {
      // Fail open: the request goes to the model as if the cache did not exist.
      return { kind: 'skip' };
    }
  }

  /**
   * Stores a freshly generated answer when it is cacheable. `usage` is required: without it the answer's model
   * (primary or fallback) cannot be verified, so it is not stored. Stream-only facts (mode, tool activity) are
   * checked by the caller via `extra`.
   */
  async storeAnswer(
    ticket: SemanticCacheStoreTicket,
    response: CoachResponse,
    usage: CoachGenerationUsage | null | undefined,
    extra: { notDirectMode?: boolean; toolActivity?: boolean } = {},
  ): Promise<void> {
    const { cache } = this.deps;
    try {
      if (extra.notDirectMode) return cache.recordStoreSkip(ticket.feature, 'not_direct_mode');
      if (extra.toolActivity) return cache.recordStoreSkip(ticket.feature, 'tool_activity');
      const decision = evaluateCoachCacheResponse(response);
      if (!decision.eligible) return cache.recordStoreSkip(ticket.feature, decision.reason);
      if (!usage) return cache.recordStoreSkip(ticket.feature, 'incomplete');
      if (usage.isFallback) return cache.recordStoreSkip(ticket.feature, 'fallback_model');
      await cache.store(ticket, toCachedCoachAnswer(response), {
        model: usage.model,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cachedTokens: usage.cachedTokens,
        thinkingTokens: usage.thinkingTokens,
      });
    } catch {
      // Storing is an optimisation; the member already has their answer.
    }
  }

  /** Drops every cached answer of one member (e.g. after they deleted memories). */
  invalidateUser(userId: string): Promise<void> {
    return this.deps.cache.invalidateUser(userId);
  }
}
