import { z } from 'zod';
import type {
  AllowanceAdjustmentRecord,
  AllowancePolicyRecord,
  FeatureWeightRecord,
  MemberSummary,
} from '../application/admin-ports.js';
import type { BillingRecordView } from '../application/ports.js';
import type {
  MemberAiUsageView,
  MemberSubscriptionView,
  PlanCatalogueEntry,
} from '../application/use-cases/admin-subscriptions.js';
import type { PlanChangeResult } from '../application/use-cases/manage-subscriptions.js';
import type { SubscriptionHistory } from '../application/use-cases/read-subscriptions.js';
import type { Entitlement } from '../domain/entitlement.js';
import {
  BILLING_PERIODS,
  GRANT_TYPES,
  MAX_CUSTOM_DAYS,
  MAX_NOTE_LENGTH,
  SUBSCRIPTION_PROVIDERS,
  type Subscription,
  type SubscriptionEvent,
  type SubscriptionPlan,
} from '../domain/subscription.js';

// ================================================================== requests

const AI_ACTIONS = ['coach_chat', 'meal_photo', 'voice_meal', 'workout_generator'] as const;
const PERIODS = ['daily', 'weekly', 'monthly'] as const;

const userIdParams = z.object({ userId: z.uuid('Must be a valid UUID') });
const planCodeSchema = z.string().regex(/^[a-z][a-z0-9_]{1,31}$/, 'Must be a plan code');
const noteSchema = z.string().trim().max(MAX_NOTE_LENGTH).nullable().optional();
const reasonSchema = z.string().trim().min(1).max(MAX_NOTE_LENGTH);
const dateTime = z.iso.datetime({ offset: true });

/** How long a grant or extension lasts. 'until' sets the expiry directly. */
export const validitySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('monthly') }),
  z.strictObject({ kind: z.literal('yearly') }),
  z.strictObject({ kind: z.literal('days'), days: z.number().int().min(1).max(MAX_CUSTOM_DAYS) }),
  z.strictObject({ kind: z.literal('until'), expiresAt: dateTime }),
]);

export const lookupMemberRequest = {
  query: z.object({ email: z.string().trim().max(254).pipe(z.email('Must be an email address')) }),
};
export const memberRequest = { params: userIdParams };
export const memberUsageRequest = {
  params: userIdParams,
  query: z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() }),
};
export const grantRequest = {
  params: userIdParams,
  body: z.strictObject({ planCode: planCodeSchema, validity: validitySchema, note: noteSchema }),
};
export const extendRequest = {
  params: userIdParams,
  body: z.strictObject({ validity: validitySchema, reason: noteSchema }),
};
export const changePlanRequest = {
  params: userIdParams,
  body: z.strictObject({ planCode: planCodeSchema, validity: validitySchema.optional(), reason: noteSchema }),
};
export const revokeRequest = { params: userIdParams, body: z.strictObject({ reason: reasonSchema }) };
export const createAdjustmentRequest = {
  params: userIdParams,
  body: z.strictObject({
    type: z.enum(['bonus', 'override']),
    period: z.enum(PERIODS),
    units: z.number().int().min(0).max(10_000_000),
    startsAt: dateTime.optional(),
    endsAt: dateTime.nullable().optional(),
    reason: reasonSchema,
  }),
};
export const revokeAdjustmentRequest = {
  params: userIdParams.extend({ adjustmentId: z.uuid('Must be a valid UUID') }),
  body: z.strictObject({ reason: noteSchema }),
};
export const setPolicyRequest = {
  params: z.object({ planCode: planCodeSchema, period: z.enum(PERIODS) }),
  body: z.strictObject({
    unitLimit: z.number().int().min(0).max(10_000_000),
    warningThresholds: z.array(z.number().int().min(1).max(100)).min(1).max(10).optional(),
    isEnforced: z.boolean().optional(),
  }),
};
export const removePolicyRequest = { params: z.object({ planCode: planCodeSchema, period: z.enum(PERIODS) }) };
export const setWeightRequest = {
  params: z.object({ action: z.enum(AI_ACTIONS) }),
  body: z.strictObject({ units: z.number().int().min(0).max(1000) }),
};

// ================================================================== responses

const iso = z.iso.datetime();
const isoDate = z.iso.date();

const memberSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  displayName: z.string(),
  role: z.string(),
  status: z.string(),
  createdAt: iso,
});

const planSchema = z.object({
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  tierRank: z.number().int(),
  isDefault: z.boolean(),
  isActive: z.boolean(),
});

const subscriptionStatus = z.enum([
  'active',
  'in_grace_period',
  'on_hold',
  'paused',
  'expired',
  'revoked',
  'superseded',
]);

const subscriptionSchema = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  planCode: z.string(),
  priceId: z.uuid().nullable(),
  billingPeriod: z.enum(BILLING_PERIODS),
  grantType: z.enum(GRANT_TYPES),
  provider: z.enum(SUBSCRIPTION_PROVIDERS),
  store: z.string().nullable(),
  providerSubscriptionId: z.string().nullable(),
  status: subscriptionStatus,
  startsAt: iso,
  expiresAt: iso,
  autoRenew: z.boolean(),
  cancelledAt: iso.nullable(),
  endedAt: iso.nullable(),
  revokedAt: iso.nullable(),
  revokedBy: z.uuid().nullable(),
  revokeReason: z.string().nullable(),
  grantedBy: z.uuid().nullable(),
  grantNote: z.string().nullable(),
  replacesSubscriptionId: z.uuid().nullable(),
  createdAt: iso,
  updatedAt: iso,
});

const entitlementSchema = z.object({
  plan: planSchema,
  source: z.enum(['subscription', 'default']),
  accessExpiresAt: iso.nullable(),
  subscription: subscriptionSchema.nullable(),
});

export const memberSubscriptionSchema = z.object({ member: memberSchema, entitlement: entitlementSchema });

const eventSchema = z.object({
  id: z.uuid(),
  subscriptionId: z.uuid(),
  eventType: z.string(),
  actorType: z.enum(['admin', 'system', 'provider', 'member']),
  actorUserId: z.uuid().nullable(),
  fromPlanCode: z.string().nullable(),
  toPlanCode: z.string().nullable(),
  fromStatus: subscriptionStatus.nullable(),
  toStatus: subscriptionStatus.nullable(),
  fromExpiresAt: iso.nullable(),
  toExpiresAt: iso.nullable(),
  reason: z.string().nullable(),
  occurredAt: iso,
});

const billingRecordSchema = z.object({
  id: z.uuid(),
  subscriptionId: z.uuid().nullable(),
  planCode: z.string().nullable(),
  recordType: z.enum(['payment', 'refund', 'complimentary', 'adjustment']),
  status: z.string(),
  provider: z.enum(SUBSCRIPTION_PROVIDERS),
  currency: z.string(),
  amountMinor: z.number().int(),
  taxMinor: z.number().int(),
  refundedMinor: z.number().int(),
  periodStart: iso.nullable(),
  periodEnd: iso.nullable(),
  description: z.string().nullable(),
  occurredAt: iso,
});

export const historySchema = z.object({
  subscriptions: z.array(subscriptionSchema),
  events: z.array(eventSchema),
  billingRecords: z.array(billingRecordSchema),
});

export const subscriptionResultSchema = subscriptionSchema;
export const planChangeSchema = z.object({
  direction: z.enum(['upgrade', 'downgrade']),
  previous: subscriptionSchema,
  subscription: subscriptionSchema,
});

const policySchema = z.object({
  id: z.uuid(),
  planCode: z.string(),
  period: z.enum(PERIODS),
  unitLimit: z.number().int(),
  warningThresholds: z.array(z.number().int()),
  isEnforced: z.boolean(),
  isActive: z.boolean(),
  createdBy: z.uuid().nullable(),
  updatedBy: z.uuid().nullable(),
  createdAt: iso,
  updatedAt: iso,
});
export const policyResultSchema = policySchema;

export const catalogueSchema = z.array(
  z.object({
    plan: planSchema,
    prices: z.array(
      z.object({
        id: z.uuid(),
        billingPeriod: z.enum(['monthly', 'yearly']),
        currency: z.string(),
        amountMinor: z.number().int(),
      }),
    ),
    allowancePolicies: z.array(policySchema),
  }),
);

const weightSchema = z.object({
  id: z.uuid(),
  action: z.enum(AI_ACTIONS),
  units: z.number().int(),
  isActive: z.boolean(),
  deactivatedAt: iso.nullable(),
  createdBy: z.uuid().nullable(),
  createdAt: iso,
});
export const weightResultSchema = weightSchema;
export const weightListSchema = z.array(weightSchema);

const adjustmentSchema = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  type: z.enum(['bonus', 'override']),
  period: z.enum(PERIODS),
  units: z.number().int(),
  startsAt: iso,
  endsAt: iso.nullable(),
  reason: z.string(),
  createdBy: z.uuid().nullable(),
  revokedAt: iso.nullable(),
  revokedBy: z.uuid().nullable(),
  createdAt: iso,
});
export const adjustmentResultSchema = adjustmentSchema;
export const adjustmentListSchema = z.array(adjustmentSchema);

const featureUsageFields = {
  requests: z.number().int(),
  allowanceUnits: z.number().int(),
  providerRequests: z.number().int(),
  failedProviderRequests: z.number().int(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  cachedTokens: z.number().int(),
  estimatedCostUsd: z.number(),
};

export const memberUsageSchema = z.object({
  userId: z.uuid(),
  planCode: z.string(),
  range: z.object({ from: isoDate, to: isoDate }),
  allowance: z.object({
    windows: z.array(
      z.object({
        period: z.enum(PERIODS),
        periodStart: isoDate,
        periodEnd: isoDate,
        resetsAt: iso,
        unitLimit: z.number().int(),
        unitsUsed: z.number().int(),
        unitsRemaining: z.number().int(),
        percentUsed: z.number(),
        warningThresholds: z.array(z.number().int()),
      }),
    ),
    warnings: z.array(
      z.object({ period: z.enum(PERIODS), periodStart: isoDate, threshold: z.number().int(), recordedAt: iso }),
    ),
  }),
  totals: z.object(featureUsageFields),
  byFeature: z.array(z.object({ feature: z.string(), ...featureUsageFields })),
  daily: z.array(
    z.object({
      date: isoDate,
      feature: z.enum(AI_ACTIONS),
      requests: z.number().int(),
      allowanceUnits: z.number().int(),
    }),
  ),
});

// ================================================================== presenters (Date -> ISO string)

const at = (d: Date) => d.toISOString();
const atOrNull = (d: Date | null) => (d ? d.toISOString() : null);

const presentMember = (m: MemberSummary) => ({ ...m, createdAt: at(m.createdAt) });
const presentPlan = (p: SubscriptionPlan) => ({ ...p });

export const presentSubscription = (s: Subscription) => ({
  ...s,
  startsAt: at(s.startsAt),
  expiresAt: at(s.expiresAt),
  cancelledAt: atOrNull(s.cancelledAt),
  endedAt: atOrNull(s.endedAt),
  revokedAt: atOrNull(s.revokedAt),
  createdAt: at(s.createdAt),
  updatedAt: at(s.updatedAt),
});

const presentEntitlement = (e: Entitlement) => ({
  plan: presentPlan(e.plan),
  source: e.source,
  accessExpiresAt: atOrNull(e.accessExpiresAt),
  subscription: e.subscription ? presentSubscription(e.subscription) : null,
});

export const presentMemberSubscription = (v: MemberSubscriptionView) => ({
  member: presentMember(v.member),
  entitlement: presentEntitlement(v.entitlement),
});

const presentEvent = (e: SubscriptionEvent) => ({
  id: e.id,
  subscriptionId: e.subscriptionId,
  eventType: e.eventType,
  actorType: e.actorType,
  actorUserId: e.actorUserId,
  fromPlanCode: e.fromPlanCode,
  toPlanCode: e.toPlanCode,
  fromStatus: e.fromStatus,
  toStatus: e.toStatus,
  fromExpiresAt: atOrNull(e.fromExpiresAt),
  toExpiresAt: atOrNull(e.toExpiresAt),
  reason: e.reason,
  occurredAt: at(e.occurredAt),
});

const presentBilling = (b: BillingRecordView) => ({
  ...b,
  periodStart: atOrNull(b.periodStart),
  periodEnd: atOrNull(b.periodEnd),
  occurredAt: at(b.occurredAt),
});

export const presentHistory = (h: SubscriptionHistory) => ({
  subscriptions: h.subscriptions.map(presentSubscription),
  events: h.events.map(presentEvent),
  billingRecords: h.billingRecords.map(presentBilling),
});

export const presentPlanChange = (r: PlanChangeResult) => ({
  direction: r.direction,
  previous: presentSubscription(r.previous),
  subscription: presentSubscription(r.subscription),
});

export const presentPolicy = (p: AllowancePolicyRecord) => ({
  ...p,
  createdAt: at(p.createdAt),
  updatedAt: at(p.updatedAt),
});

export const presentCatalogue = (entries: PlanCatalogueEntry[]) =>
  entries.map((e) => ({
    plan: presentPlan(e.plan),
    prices: e.prices.map(({ id, billingPeriod, currency, amountMinor }) => ({ id, billingPeriod, currency, amountMinor })),
    allowancePolicies: e.allowancePolicies.map(presentPolicy),
  }));

export const presentWeight = (w: FeatureWeightRecord) => ({
  ...w,
  deactivatedAt: atOrNull(w.deactivatedAt),
  createdAt: at(w.createdAt),
});

export const presentAdjustment = (a: AllowanceAdjustmentRecord) => ({
  id: a.id,
  userId: a.userId,
  type: a.adjustmentType,
  period: a.period,
  units: a.unitAmount,
  startsAt: at(a.startsAt),
  endsAt: atOrNull(a.endsAt),
  reason: a.reason,
  createdBy: a.createdBy,
  revokedAt: atOrNull(a.revokedAt),
  revokedBy: a.revokedBy,
  createdAt: at(a.createdAt),
});

export const presentMemberUsage = (u: MemberAiUsageView) => ({
  userId: u.userId,
  planCode: u.planCode,
  range: u.range,
  allowance: {
    windows: u.allowance.windows.map((w) => ({
      period: w.period,
      periodStart: w.periodStart,
      periodEnd: w.periodEnd,
      resetsAt: at(w.resetsAt),
      unitLimit: w.unitLimit,
      unitsUsed: w.unitsUsed,
      unitsRemaining: w.unitsRemaining,
      percentUsed: w.percentUsed,
      warningThresholds: [...w.warningThresholds],
    })),
    warnings: u.allowance.warnings.map((w) => ({
      period: w.period,
      periodStart: w.periodStart,
      threshold: w.threshold,
      recordedAt: at(w.deliveredAt),
    })),
  },
  totals: u.totals,
  byFeature: u.byFeature,
  daily: u.daily.map((d) => ({ date: d.date, feature: d.action, requests: d.requests, allowanceUnits: d.allowanceUnits })),
});
