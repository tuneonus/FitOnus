import { z } from 'zod';
import {
  BILLING_PAGE_MAX,
  type MemberAiAllowanceView,
  type MemberBillingPage,
  type MemberPlansView,
  type MemberSubscriptionStatusView,
} from '../application/use-cases/member-subscriptions.js';
import { BILLING_PERIODS, GRANT_TYPES, SUBSCRIPTION_PROVIDERS, type SubscriptionPlan } from '../domain/subscription.js';

// ================================================================== requests

export const billingHistoryRequest = {
  query: z.object({
    cursor: z.uuid('Must be a cursor returned by this endpoint').optional(),
    limit: z.coerce.number().int().min(1).max(BILLING_PAGE_MAX).optional(),
  }),
};

// ================================================================== responses

const iso = z.iso.datetime();
const isoDate = z.iso.date();
const PERIODS = ['daily', 'weekly', 'monthly'] as const;
const AI_ACTIONS = ['coach_chat', 'meal_photo', 'voice_meal', 'workout_generator'] as const;

const planSchema = z.object({
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  tierRank: z.number().int(),
  isDefault: z.boolean(),
});

export const memberPlansSchema = z.object({
  currentPlanCode: z.string(),
  plans: z.array(
    planSchema.extend({
      isCurrent: z.boolean(),
      prices: z.array(
        z.object({ billingPeriod: z.enum(['monthly', 'yearly']), currency: z.string(), amountMinor: z.number().int() }),
      ),
      allowances: z.array(
        z.object({
          period: z.enum(PERIODS),
          unitLimit: z.number().int().nullable(),
          warningThresholds: z.array(z.number().int()),
        }),
      ),
    }),
  ),
});

export const mySubscriptionSchema = z.object({
  asOf: iso,
  plan: planSchema,
  source: z.enum(['subscription', 'default']),
  isComplimentary: z.boolean(),
  accessExpiresAt: iso.nullable(),
  daysRemaining: z.number().int().nullable(),
  subscription: z
    .object({
      id: z.uuid(),
      planCode: z.string(),
      status: z.enum(['active', 'in_grace_period', 'on_hold', 'paused', 'expired']),
      accessState: z.enum(['active', 'grace_period', 'not_started', 'on_hold', 'paused', 'elapsed']),
      grantType: z.enum(GRANT_TYPES),
      provider: z.enum(SUBSCRIPTION_PROVIDERS),
      billingPeriod: z.enum(BILLING_PERIODS),
      startsAt: iso,
      expiresAt: iso,
      autoRenew: z.boolean(),
      cancelledAt: iso.nullable(),
    })
    .nullable(),
});

export const myAiAllowanceSchema = z.object({
  asOf: iso,
  planCode: z.string(),
  windows: z.array(
    z.object({
      period: z.enum(PERIODS),
      periodStart: isoDate,
      periodEnd: isoDate,
      resetsAt: iso,
      unitLimit: z.number().int().nullable(),
      unitsUsed: z.number().int(),
      unitsRemaining: z.number().int().nullable(),
      percentUsed: z.number().nullable(),
      warningThresholds: z.array(z.number().int()),
      thresholdsReached: z.array(z.number().int()),
      exhausted: z.boolean(),
    }),
  ),
  featureWeights: z.array(z.object({ feature: z.enum(AI_ACTIONS), units: z.number().int() })),
  byFeature: z.array(z.object({ feature: z.enum(AI_ACTIONS), requests: z.number().int(), unitsUsed: z.number().int() })),
});

export const myBillingHistorySchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      recordType: z.enum(['payment', 'refund', 'complimentary', 'adjustment']),
      status: z.string(),
      provider: z.enum(SUBSCRIPTION_PROVIDERS),
      planCode: z.string().nullable(),
      planName: z.string().nullable(),
      currency: z.string(),
      amountMinor: z.number().int(),
      taxMinor: z.number().int(),
      refundedMinor: z.number().int(),
      periodStart: iso.nullable(),
      periodEnd: iso.nullable(),
      description: z.string().nullable(),
      occurredAt: iso,
    }),
  ),
  nextCursor: z.uuid().nullable(),
});

// ================================================================== presenters (Date -> ISO string)

const at = (d: Date) => d.toISOString();
const atOrNull = (d: Date | null) => (d ? d.toISOString() : null);
const presentPlan = ({ code, name, description, tierRank, isDefault }: SubscriptionPlan) => ({
  code,
  name,
  description,
  tierRank,
  isDefault,
});

export const presentMemberPlans = (v: MemberPlansView) => ({
  currentPlanCode: v.currentPlanCode,
  plans: v.plans.map((p) => ({ ...presentPlan(p.plan), isCurrent: p.isCurrent, prices: p.prices, allowances: p.allowances })),
});

export const presentMySubscription = (v: MemberSubscriptionStatusView) => {
  const s = v.entitlement.subscription;
  return {
    asOf: at(v.asOf),
    plan: presentPlan(v.entitlement.plan),
    source: v.entitlement.source,
    isComplimentary: v.isComplimentary,
    accessExpiresAt: atOrNull(v.entitlement.accessExpiresAt),
    daysRemaining: v.daysRemaining,
    subscription:
      s && v.accessState
        ? {
            id: s.id,
            planCode: s.planCode,
            // A subscription past its expiry is reported as expired even before the expiry sweep records it.
            status: v.accessState === 'elapsed' ? ('expired' as const) : s.status,
            accessState: v.accessState,
            grantType: s.grantType,
            provider: s.provider,
            billingPeriod: s.billingPeriod,
            startsAt: at(s.startsAt),
            expiresAt: at(s.expiresAt),
            autoRenew: s.autoRenew,
            cancelledAt: atOrNull(s.cancelledAt),
          }
        : null,
  };
};

export const presentMyAiAllowance = (v: MemberAiAllowanceView) => ({
  ...v,
  asOf: at(v.asOf),
  windows: v.windows.map((w) => ({ ...w, resetsAt: at(w.resetsAt) })),
});

export const presentMyBillingHistory = (page: MemberBillingPage) => ({
  items: page.items.map((b) => ({
    id: b.id,
    recordType: b.recordType,
    status: b.status,
    provider: b.provider,
    planCode: b.planCode,
    planName: b.planName,
    currency: b.currency,
    amountMinor: b.amountMinor,
    taxMinor: b.taxMinor,
    refundedMinor: b.refundedMinor,
    periodStart: atOrNull(b.periodStart),
    periodEnd: atOrNull(b.periodEnd),
    description: b.description,
    occurredAt: at(b.occurredAt),
  })),
  nextCursor: page.nextCursor,
});
