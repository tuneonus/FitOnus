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

/**
 * Presentation only: badges, taglines and benefits on each plan card. Every plan includes every AI feature, so the
 * paid benefits describe a larger AI allowance only; never list features, priority or unlimited use that plans
 * don't differ by. Configured multipliers come from `planUsageHighlights`.
 */
export const PLAN_PRESENTATION: Record<
  PlanCode,
  { badge?: string; tagline: string; includes: string; highlights: string[] }
> = {
  pro: {
    badge: 'Highest AI Allowance',
    tagline: 'Reach your full potential',
    includes: 'Everything in Plus, plus:',
    highlights: [
      'The largest daily and weekly AI allowances',
      'More AI support throughout your day',
      'More room for intensive workout and nutrition planning',
      'Made for power users and dedicated fitness enthusiasts',
    ],
  },
  plus: {
    badge: 'Recommended',
    tagline: 'Build healthier habits',
    includes: 'Everything in Free, plus:',
    highlights: [
      'Higher AI usage limits',
      'More AI coaching conversations',
      'More food photo analyses',
      'More voice meal logging',
      'More AI workout plans',
      'Greater flexibility for everyday fitness',
    ],
  },
  free: {
    tagline: 'Start your journey',
    includes: 'Included in Free:',
    highlights: [
      'Personal fitness dashboard',
      'Workout and activity tracking',
      'Nutrition and calorie tracking',
      'Body progress insights',
      'AI fitness coaching',
      'Limited AI-powered meal and workout assistance',
    ],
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
