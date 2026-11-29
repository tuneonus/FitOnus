/**
 * AI memory lifecycle rules (Phase 06): expiry, retention, deduplication and supersession.
 *
 * Pure functions and constants only. The extraction worker, the memory use cases and the PostgreSQL repository all
 * read their thresholds from here, so one change to a policy applies everywhere.
 */

import type { MemoryCategory, MemoryStatus } from './coach-memory.types.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** An unanswered memory suggestion is deleted after this many days. */
export const PENDING_SUGGESTION_TTL_DAYS = 30;

/**
 * Lifetime of an approved, conversation-extracted memory, by category. Categories not listed never expire: goals,
 * preferences and health facts stay until the member edits or deletes them. Manually written memories never expire.
 */
export const EXTRACTED_MEMORY_TTL_DAYS: Readonly<Partial<Record<MemoryCategory, number>>> = {
  progress: 180,
  conversations: 90,
};

/** Dismissed suggestions are kept this long so the same fact is not suggested again, then deleted. */
export const DISMISSED_RETENTION_DAYS = 90;

/** Memories replaced by a newer fact are kept this long for provenance, then deleted. */
export const SUPERSEDED_RETENTION_DAYS = 90;

/** Cosine similarity at or above which two memory vectors state the same fact. */
export const MEMORY_DUPLICATE_SIMILARITY = 0.92;

/** Cosine similarity a memory needs before meaning (not only keywords) raises its rank for a coach message. */
export const MEMORY_RELEVANCE_MIN_SIMILARITY = 0.6;

/** Rank points per unit of cosine similarity (0.8 similarity adds 6.4; one shared keyword adds 2). */
export const MEMORY_SEMANTIC_SCORE_WEIGHT = 8;

/** Most existing memories the extractor accepts as reference (Python contract `existing_memories` max_length). */
export const MAX_EXTRACTOR_REFERENCE_MEMORIES = 50;

/** A memory the worker compares new candidates against. */
export interface MemoryReference {
  id: string;
  category: MemoryCategory;
  text: string;
  status: Extract<MemoryStatus, 'active' | 'pending_approval' | 'dismissed'>;
}

export function pendingSuggestionExpiry(now: Date): Date {
  return new Date(now.getTime() + PENDING_SUGGESTION_TTL_DAYS * DAY_MS);
}

/** Expiry of a memory when its suggestion is approved; null when the memory should not expire. */
export function approvedMemoryExpiry(
  memory: { category: MemoryCategory; sourceConversationId?: string | null | undefined },
  now: Date,
): Date | null {
  if (!memory.sourceConversationId) return null;
  const days = EXTRACTED_MEMORY_TTL_DAYS[memory.category];
  return days === undefined ? null : new Date(now.getTime() + days * DAY_MS);
}

/** Lowercase letters/digits only, without a leading `[CATEGORY]:` prefix. Latin script only (as before Phase 06). */
export function normalizeMemoryText(text: string): string {
  return text
    .replace(/^\[[A-Z_]+\]:\s*/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Share of the shorter text's significant words that the other text also contains (0..1). */
function wordOverlap(a: string, b: string): number {
  const wordsA = a.split(' ').filter((w) => w.length > 2);
  const wordsB = b.split(' ').filter((w) => w.length > 2);
  if (wordsA.length === 0 || wordsB.length === 0) return 0;
  const common = wordsA.filter((w) => wordsB.includes(w));
  return common.length / Math.min(wordsA.length, wordsB.length);
}

/** True when two memory texts state the same fact: containment, or at least 60% shared significant words. */
export function isLexicalDuplicate(candidate: string, known: string): boolean {
  const a = normalizeMemoryText(candidate);
  const b = normalizeMemoryText(known);
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  return wordOverlap(a, b) >= 0.6;
}

/**
 * The memory a new fact replaces, found from the extractor's `supersedesQuote`. Only active memories and pending
 * suggestions can be replaced. Exact text wins, then containment, then the highest word overlap (at least 0.6);
 * the same category breaks ties. Returns null when nothing matches.
 */
export function resolveSupersedeTarget(
  supersedesQuote: string | null | undefined,
  category: MemoryCategory,
  references: readonly MemoryReference[],
): MemoryReference | null {
  const quote = normalizeMemoryText(supersedesQuote ?? '');
  if (quote.length < 3) return null;

  let best: { ref: MemoryReference; score: number } | null = null;
  for (const ref of references) {
    if (ref.status !== 'active' && ref.status !== 'pending_approval') continue;
    const known = normalizeMemoryText(ref.text);
    if (!known) continue;
    let score: number;
    if (known === quote) score = 3;
    else if (known.includes(quote) || quote.includes(known)) score = 2;
    else {
      const overlap = wordOverlap(quote, known);
      if (overlap < 0.6) continue;
      score = overlap;
    }
    if (ref.category === category) score += 0.5;
    if (!best || score > best.score) best = { ref, score };
  }
  return best?.ref ?? null;
}

/** Memories are embedded as documents, in the same 768-d space as knowledge chunks (queries: RETRIEVAL_QUERY). */
export const MEMORY_EMBEDDING_TASK_TYPE = 'RETRIEVAL_DOCUMENT';
export const MEMORY_EMBEDDING_DIMENSIONS = 768;
