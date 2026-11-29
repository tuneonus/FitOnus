import type { PlanCode, SubscriptionPlan } from './types/subscription';

/**
 * Member API paths (M06 and the M07-A access requests, backend/docs/subscriptions.md). Change them here only.
 */
export const SUBSCRIPTION_ENDPOINTS = {
  me: '/subscriptions/me',
  plans: '/subscriptions/plans',
  aiUsage: '/subscriptions/me/ai-allowance',
  billingHistory: '/subscriptions/me/billing-history',
  accessRequests: '/subscriptions/me/access-requests',
} as const;

/** Approved usage warning thresholds (percent of a window's allowance). No warning below the first one. */
export const USAGE_WARNING_THRESHOLDS = [80, 90, 100] as const;

/**
 * The approved price catalogue (Monetization decision; seeded by migration 0037 in paise). Used only while the
 * plans endpoint is not deployed. Allowance amounts are deliberately absent: they are not decided yet.
 */
export const APPROVED_PLAN_CATALOGUE: SubscriptionPlan[] = [
  {
    code: 'free',
    name: 'Free',
    description: 'Core tracking with a basic AI allowance.',
    tierRank: 0,
    isDefault: true,
    prices: [],
  },
  {
    code: 'plus',
    name: 'Plus',
    description: 'A larger AI allowance.',
    tierRank: 1,
    isDefault: false,
    prices: [
      { billingPeriod: 'monthly', currency: 'INR', amountMinor: 9900 },
      { billingPeriod: 'yearly', currency: 'INR', amountMinor: 99900 },
    ],
  },
  {
    code: 'pro',
    name: 'Pro',
    description: 'The largest AI allowance.',
    tierRank: 2,
    isDefault: false,
    prices: [
      { billingPeriod: 'monthly', currency: 'INR', amountMinor: 19900 },
      { billingPeriod: 'yearly', currency: 'INR', amountMinor: 199900 },
    ],
  },
];

/** Presentation only: the approved badges, reference taglines and the factual highlights on each plan card. */
export const PLAN_PRESENTATION: Record<PlanCode, { badge?: string; tagline: string; highlights: string[] }> = {
  pro: {
    badge: 'Premium',
    tagline: 'Full AI power for serious results',
    highlights: ['Largest weekly and monthly AI allowance', 'Everything in Plus'],
  },
  plus: {
    badge: 'Most Popular',
    tagline: 'More AI, faster progress',
    highlights: ['Larger weekly and monthly AI allowance', 'Everything in Free'],
  },
  free: {
    tagline: 'Get started with essential AI tools',
    highlights: ['Limited AI access', 'All core tracking features'],
  },
};

/** Plan card order on the Choose Your Plan screen (approved reference: highest tier first). */
export const PLAN_DISPLAY_ORDER: PlanCode[] = ['pro', 'plus', 'free'];

/** Display labels for AI feature codes, used only when the API sends no label. */
export const AI_FEATURE_LABELS: Record<string, string> = {
  coach_chat: 'AI Coach (Chat)',
  voice_meal: 'Voice Meal Entry',
  meal_photo: 'Food Analysis',
  workout_generator: 'Workout Plan',
};

/** Longest note a member can attach to an access request (backend limit). */
export const ACCESS_REQUEST_MESSAGE_MAX = 500;
