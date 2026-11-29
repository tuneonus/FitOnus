import type { CoachStreamEvent } from '../domain/coach-stream.types.js';
import type {
  ChatMessageTurn,
  KnowledgeContextPayloadItem,
  UserFitnessContext,
} from '../domain/coach.types.js';

export interface CoachChatStreamRequest {
  readonly requestId: string;
  readonly userId: string;
  readonly message: string;
  readonly history: readonly ChatMessageTurn[];
  readonly context: UserFitnessContext;
  readonly memories?: readonly string[] | undefined;
  readonly knowledge?: readonly KnowledgeContextPayloadItem[] | undefined;
  readonly conversationId?: string | undefined;
  readonly clientMessageId?: string | undefined;
  readonly idempotencyKey?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface CoachChatStreamService {
  streamReply(
    request: CoachChatStreamRequest,
    onEvent: (event: CoachStreamEvent) => Promise<void>,
  ): Promise<void>;
}

/** Opaque proof that this request owns a dedup slot; handed back to `finish`. */
export interface StreamDedupLease {
  readonly backend: string;
}

export type StreamDedupBegin =
  /** Run the stream. `lease` is null when the request carries no idempotency key and no client message id. */
  | { readonly kind: 'claimed'; readonly lease: StreamDedupLease | null }
  /** A request with the same key is streaming right now (on any instance, when the store is shared). */
  | { readonly kind: 'in_progress' }
  /** The idempotency key was already used for a different message. */
  | { readonly kind: 'key_reused' }
  /** The same request already completed: send these events again instead of calling the model. */
  | { readonly kind: 'replay'; readonly events: readonly CoachStreamEvent[] };

export interface StreamDedupRequest {
  readonly userId: string;
  readonly idempotencyKey?: string | undefined;
  readonly clientMessageId?: string | undefined;
  /** Hash of (user, message, conversation); a replay is only served for an identical request. */
  readonly digest: string;
}

/**
 * Duplicate-request protection for streamed coach replies: one in-flight stream per idempotency key (or client
 * message id), and a short-lived replay of completed streams for idempotency-key retries.
 */
export interface CoachStreamDedupStore {
  begin(request: StreamDedupRequest): Promise<StreamDedupBegin>;
  /**
   * Frees the slot. `completedEvents` is non-null only for a stream that completed normally; it is kept for replay
   * when the request had an idempotency key. Must not throw.
   */
  finish(lease: StreamDedupLease | null, completedEvents: readonly CoachStreamEvent[] | null): Promise<void>;
}
