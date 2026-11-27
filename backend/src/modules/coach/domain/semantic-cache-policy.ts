/**
 * What the AI Coach may serve from the semantic response cache, and what must match exactly for a reuse.
 *
 * Pure and deterministic (no I/O). The rules are deliberately one-sided: wrongly bypassing the cache costs one
 * ordinary model call, while wrongly serving a cached answer gives a member a confident answer to a question they
 * did not ask, possibly about their health. So every pattern below errs towards "do not cache".
 */

import { classifyCoachQueryIntent, mentionsInjuryOrPain, type CoachQueryIntent } from './intent-router.js';
import type { CoachResponse, UserFitnessContext } from './coach.types.js';

export type CoachCacheRequestBypassReason =
  | 'intent_not_cacheable'
  | 'message_length'
  | 'injury_or_pain'
  | 'sensitive_health'
  | 'personal_data'
  | 'personal_assessment'
  | 'time_sensitive';

export type CoachCacheResponseSkipReason = 'tool_calls' | 'blocks' | 'medical_note' | 'empty_text';

export const MIN_CACHEABLE_MESSAGE_CHARS = 12;
export const MAX_CACHEABLE_MESSAGE_CHARS = 500;

/**
 * Greetings are cheap and time-of-day dependent; metric lookups ask for the member's live numbers (fresh database
 * state). Both always go to the model.
 */
const CACHEABLE_INTENTS: ReadonlySet<CoachQueryIntent> = new Set([
  'exercise_coaching',
  'nutrition_coaching',
  'general',
]);

// Medical and clinical topics: an answer must be produced for this exact question every time (and Python adds its
// own medical guardrails on the way). English, Tamil script (no \b: it does not work on Tamil letters) and Tanglish.
const RE_SENSITIVE_HEALTH =
  /\b(?:medic(?:ation|ine|al)|pills?|tablets?|drugs?|dosage|dose|steroids?|sarms?|clenbuterol|peptides?|insulin|metformin|diabet\w*|blood\s*(?:pressure|sugar)|hypertension|cholesterol|heart\s+(?:problem|condition|disease|attack|issue|surgery|murmur)s?|cardiac|chest\s*pain|palpitations?|dizz\w*|faint\w*|blackout|pregnan\w*|breast\s*feed\w*|postpartum|menstrua\w*|period\s+(?:cramps|pain|cycle)|on\s+(?:my\s+)?period|pcos|pcod|thyroid|kidney|liver|surgery|operation|doctor|physician|diagnos\w*|symptoms?|disease|disorder|anorexi\w*|bulimi\w*|binge|purg\w*|self[\s-]*harm|suicid\w*|kill\s+myself|depress\w*|anxiety|panic|allerg\w*|asthma|cancer|tumou?r|fever|infection|covid|blood\s*test|bp|sugar\s+(?:problem|level|patient)|marunthu|mathirai|doctor\s*kitta)\b|மருந்து|மாத்திரை|கர்ப்ப|சர்க்கரை\s*நோய்|இதய|மருத்துவ|ரத்த\s*அழுத்த|காய்ச்சல்/iu;

// Questions that ask for an assessment of the member's own state or record. The answer would be about them, now.
const RE_PERSONAL_ASSESSMENT =
  /\b(?:am\s+i|how\s+am\s+i|how(?:'s|\s+is)\s+my|my\s+(?:progress|weight|bmi|body\s*fat|calories|intake|macros|plan|program(?:me)?|routine|results?|stats|numbers|data|logs?|meals?|workouts?|goals?|streak|history|score|level|diet\s+so\s+far)|did\s+i|have\s+i|was\s+i|i\s+(?:ate|have\s+eaten|had|drank|logged|lifted|ran|weigh|gained|lost|skipped|missed)|should\s+i\s+be\s+(?:worried|concerned)|is\s+(?:it|this|that)\s+(?:normal|safe|ok|okay|bad|dangerous)\s+for\s+me|in\s+my\s+case|my\s+situation|en\s+(?:weight|progress|diet)|naan\s+(?:saapten|saaptan|panninen))\b/i;

// Time-dependent questions: the right answer changes with the clock even when nothing else does.
const RE_TIME_SENSITIVE =
  /\b(?:today'?s?|tonight|tomorrow|yesterday|now|right\s+now|currently|current|this\s+(?:morning|afternoon|evening|week|month|year)|last\s+(?:night|week|month)|so\s+far|latest|recent(?:ly)?|lately|at\s+the\s+moment|this\s+weekend|innaiku|innikku|ippo|ippa|nethu|naalaiku|naalaikku)\b|இன்று|இன்னைக்கு|நேற்று|நாளை|இப்போது|இப்ப/iu;

// Personal identifiers have no place in a reusable entry.
const RE_EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const RE_PHONE = /(?:\+?\d[\s-]?){9,}\d/;
const RE_SELF_IDENTIFYING =
  /\b(?:my\s+name\s+is|i\s+live\s+(?:in|at)|my\s+address|my\s+(?:phone|number|email))\b/i;

export type CoachCacheRequestDecision =
  | { readonly eligible: true; readonly intent: CoachQueryIntent }
  | { readonly eligible: false; readonly reason: CoachCacheRequestBypassReason };

/**
 * Message-level eligibility, decided before any context is loaded. A request that passes still has to pass the
 * context-level checks (no conversation history) and the answer-level checks (`evaluateCoachCacheResponse`).
 */
export function evaluateCoachCacheRequest(message: string): CoachCacheRequestDecision {
  const text = message.trim();
  if (text.length < MIN_CACHEABLE_MESSAGE_CHARS || text.length > MAX_CACHEABLE_MESSAGE_CHARS) {
    return { eligible: false, reason: 'message_length' };
  }
  // Safety-related checks first, so the recorded reason is the most important one.
  if (mentionsInjuryOrPain(text) || /வலி|காயம்|சுளுக்கு/u.test(text)) {
    return { eligible: false, reason: 'injury_or_pain' };
  }
  if (RE_SENSITIVE_HEALTH.test(text)) return { eligible: false, reason: 'sensitive_health' };
  if (RE_EMAIL.test(text) || RE_PHONE.test(text) || RE_SELF_IDENTIFYING.test(text)) {
    return { eligible: false, reason: 'personal_data' };
  }
  if (RE_PERSONAL_ASSESSMENT.test(text)) return { eligible: false, reason: 'personal_assessment' };
  if (RE_TIME_SENSITIVE.test(text)) return { eligible: false, reason: 'time_sensitive' };
  const intent = classifyCoachQueryIntent(text);
  if (!CACHEABLE_INTENTS.has(intent)) return { eligible: false, reason: 'intent_not_cacheable' };
  return { eligible: true, intent };
}

export type CoachCacheResponseDecision =
  { readonly eligible: true } | { readonly eligible: false; readonly reason: CoachCacheResponseSkipReason };

/**
 * Answer-level eligibility. Only plain, read-only text answers are reusable:
 * - tool calls mean the answer embeds results fetched from live data at generation time;
 * - blocks are structured, and an `action` block can write data after one tap;
 * - a medical note marks a safety-sensitive answer that must be produced fresh.
 */
export function evaluateCoachCacheResponse(response: CoachResponse): CoachCacheResponseDecision {
  if (response.toolCalls && response.toolCalls.length > 0) return { eligible: false, reason: 'tool_calls' };
  if (response.blocks && response.blocks.length > 0) return { eligible: false, reason: 'blocks' };
  if (response.medicalNote === true) return { eligible: false, reason: 'medical_note' };
  if (!response.text || !response.text.trim()) return { eligible: false, reason: 'empty_text' };
  return { eligible: true };
}

// Words whose presence flips or narrows the meaning of a question while barely moving its embedding
// ("protein to LOSE weight" vs "to GAIN weight"). Mapped to a canonical term; the set of terms must match exactly.
const POLARITY_TERMS: Readonly<Record<string, string>> = {
  lose: 'lose',
  losing: 'lose',
  loss: 'lose',
  lost: 'lose',
  gain: 'gain',
  gaining: 'gain',
  gains: 'gain',
  bulk: 'bulk',
  bulking: 'bulk',
  cut: 'cut',
  cutting: 'cut',
  before: 'before',
  pre: 'before',
  after: 'after',
  post: 'after',
  during: 'during',
  more: 'more',
  most: 'more',
  less: 'less',
  least: 'less',
  fewer: 'less',
  increase: 'increase',
  increasing: 'increase',
  raise: 'increase',
  decrease: 'decrease',
  decreasing: 'decrease',
  reduce: 'decrease',
  reducing: 'decrease',
  high: 'high',
  higher: 'high',
  low: 'low',
  upper: 'upper',
  lower: 'lower',
  morning: 'morning',
  evening: 'evening',
  night: 'night',
  beginner: 'beginner',
  beginners: 'beginner',
  novice: 'beginner',
  intermediate: 'intermediate',
  advanced: 'advanced',
  men: 'men',
  man: 'men',
  male: 'men',
  women: 'women',
  woman: 'women',
  female: 'women',
  vegan: 'vegan',
  vegetarian: 'vegetarian',
  veg: 'vegetarian',
  nonveg: 'nonveg',
  keto: 'keto',
  home: 'home',
  gym: 'gym',
  outdoor: 'outdoor',
  fast: 'fast',
  fasting: 'fasting',
  slow: 'slow',
  heavy: 'heavy',
  light: 'light',
  vs: 'compare',
  versus: 'compare',
  or: 'compare',
  better: 'compare',
  compare: 'compare',
};

const NEGATION =
  /\b(?:not|no|never|without|avoid|stop|skip|don'?t|doesn'?t|shouldn'?t|can'?t|cannot|isn'?t|aren'?t|won'?t|wouldn'?t|instead|except|illa|vendaam|venam|koodathu)\b|இல்லை|வேண்டாம்|கூடாது/iu;

const TANGLISH_MARKERS =
  /\b(?:evlo|evvalo|enna|epdi|eppadi|panna|pannalama|saapdalama|saapdanum|sapdalama|venum|vendum|romba|konjam|thanni|saapadu|udambu|seiyalama|pannanum)\b/i;

/**
 * A short signature of the parts of a question that embeddings handle poorly: numbers, negation, contrastive terms
 * and language. It is part of the exact-match material, so two questions are only compared when it is identical.
 * This narrows (it does not eliminate) the classic semantic-cache false hit: "3 sets" vs "5 sets", "should I" vs
 * "should I not", "before" vs "after", an English answer served for a Tamil question.
 */
export function coachQuestionGuardSignature(message: string): string {
  const text = message.toLowerCase();
  const numbers = [...new Set(text.match(/\d+(?:[.,]\d+)?/g) ?? [])].sort();
  const terms = [
    ...new Set(
      (text.match(/[a-z]+/g) ?? [])
        // Plurals map like their singular ("vegetarians" -> vegetarian).
        .map(
          (word) =>
            POLARITY_TERMS[word] ?? (word.endsWith('s') ? POLARITY_TERMS[word.slice(0, -1)] : undefined),
        )
        .filter((t): t is string => Boolean(t)),
    ),
  ].sort();
  const script = /[஀-௿]/u.test(message) ? 'tamil' : TANGLISH_MARKERS.test(text) ? 'tanglish' : 'latin';
  return `script=${script};neg=${NEGATION.test(text) ? 1 : 0};terms=${terms.join(',')};nums=${numbers.join(',')}`;
}

/** Deterministic JSON: object keys sorted at every level, so equal data always produces equal text. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/**
 * Everything besides the question's wording that a coach answer depends on, in canonical form: the exact fitness
 * context and memories the model was (or would be) given, the timezone they were computed in, and the question's
 * guard signature. The cache only reuses an answer when this matches EXACTLY, so an answer computed from yesterday's
 * numbers, a different goal or a since-deleted memory is never served. Hashed with the server's HMAC key by the
 * cache; never stored.
 */
export function coachExactMatchMaterial(input: {
  message: string;
  context: UserFitnessContext;
  memories: readonly string[];
  timezone?: string | null | undefined;
}): string {
  return canonicalJson({
    v: 1,
    guard: coachQuestionGuardSignature(input.message),
    timezone: input.timezone || 'UTC',
    context: input.context,
    memories: input.memories,
  });
}
