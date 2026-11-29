/** Response and request shapes of the backend admin subscription API (M04, `backend/docs/subscriptions.md`). */

export type AllowancePeriod = 'weekly' | 'monthly';
export type AiAction = 'coach_chat' | 'meal_photo' | 'voice_meal' | 'workout_generator';
export type SubscriptionStatus =
  | 'active'
  | 'in_grace_period'
  | 'on_hold'
  | 'paused'
  | 'expired'
  | 'revoked'
  | 'superseded';

export const ALLOWANCE_PERIODS: readonly AllowancePeriod[] = ['weekly', 'monthly'];
export const AI_ACTIONS: readonly AiAction[] = ['coach_chat', 'voice_meal', 'meal_photo', 'workout_generator'];

/** Backend limits, mirrored for form hints and client-side checks. */
export const MAX_CUSTOM_DAYS = 3660;
export const MAX_NOTE_LENGTH = 500;
export const MAX_UNIT_LIMIT = 10_000_000;
export const MAX_FEATURE_WEIGHT = 1000;
export const DEFAULT_WARNING_THRESHOLDS: readonly number[] = [80, 90, 100];

export interface SubscriptionPlan {
  code: string;
  name: string;
  description: string | null;
  tierRank: number;
  isDefault: boolean;
  isActive: boolean;
}

export interface Subscription {
  id: string;
  userId: string;
  planCode: string;
  priceId: string | null;
  billingPeriod: 'monthly' | 'yearly' | 'custom';
  grantType: 'complimentary' | 'paid' | 'trial';
  provider: 'manual' | 'revenuecat' | 'razorpay';
  store: string | null;
  providerSubscriptionId: string | null;
  status: SubscriptionStatus;
  startsAt: string;
  expiresAt: string;
  autoRenew: boolean;
  cancelledAt: string | null;
  endedAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  revokeReason: string | null;
  grantedBy: string | null;
  grantNote: string | null;
  replacesSubscriptionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MemberSubscription {
  member: { id: string; email: string; displayName: string; role: string; status: string; createdAt: string };
  entitlement: {
    plan: SubscriptionPlan;
    source: 'subscription' | 'default';
    accessExpiresAt: string | null;
    subscription: Subscription | null;
  };
}

export interface SubscriptionEvent {
  id: string;
  subscriptionId: string;
  eventType: string;
  actorType: 'admin' | 'system' | 'provider' | 'member';
  actorUserId: string | null;
  fromPlanCode: string | null;
  toPlanCode: string | null;
  fromStatus: SubscriptionStatus | null;
  toStatus: SubscriptionStatus | null;
  fromExpiresAt: string | null;
  toExpiresAt: string | null;
  reason: string | null;
  occurredAt: string;
}

export interface BillingRecord {
  id: string;
  subscriptionId: string | null;
  planCode: string | null;
  recordType: 'payment' | 'refund' | 'complimentary' | 'adjustment';
  status: string;
  provider: Subscription['provider'];
  currency: string;
  amountMinor: number;
  taxMinor: number;
  refundedMinor: number;
  periodStart: string | null;
  periodEnd: string | null;
  description: string | null;
  occurredAt: string;
}

export interface SubscriptionHistory {
  subscriptions: Subscription[];
  events: SubscriptionEvent[];
  billingRecords: BillingRecord[];
}

export interface PlanChange {
  direction: 'upgrade' | 'downgrade';
  previous: Subscription;
  subscription: Subscription;
}

export interface AllowancePolicy {
  id: string;
  planCode: string;
  period: AllowancePeriod;
  unitLimit: number;
  warningThresholds: number[];
  isActive: boolean;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlanCatalogueEntry {
  plan: SubscriptionPlan;
  prices: Array<{ id: string; billingPeriod: 'monthly' | 'yearly'; currency: string; amountMinor: number }>;
  allowancePolicies: AllowancePolicy[];
}

export interface FeatureWeight {
  id: string;
  action: AiAction;
  units: number;
  isActive: boolean;
  deactivatedAt: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface AllowanceAdjustment {
  id: string;
  userId: string;
  type: 'bonus' | 'override';
  period: AllowancePeriod;
  units: number;
  startsAt: string;
  endsAt: string | null;
  reason: string;
  createdBy: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  createdAt: string;
}

export interface UsageFields {
  requests: number;
  allowanceUnits: number;
  providerRequests: number;
  failedProviderRequests: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  estimatedCostUsd: number;
}

export interface MemberAiUsage {
  userId: string;
  planCode: string;
  range: { from: string; to: string };
  allowance: {
    windows: Array<{
      period: AllowancePeriod;
      periodStart: string;
      periodEnd: string;
      resetsAt: string;
      unitLimit: number;
      unitsUsed: number;
      unitsRemaining: number;
      percentUsed: number;
      warningThresholds: number[];
    }>;
    warnings: Array<{ period: AllowancePeriod; periodStart: string; threshold: number; recordedAt: string }>;
  };
  totals: UsageFields;
  byFeature: Array<UsageFields & { feature: string }>;
  daily: Array<{ date: string; feature: AiAction; requests: number; allowanceUnits: number }>;
}

export type Validity =
  | { kind: 'monthly' }
  | { kind: 'yearly' }
  | { kind: 'days'; days: number }
  | { kind: 'until'; expiresAt: string };

export interface GrantInput {
  planCode: string;
  validity: Validity;
  note?: string;
}
export interface ExtendInput {
  validity: Validity;
  reason?: string;
}
export interface ChangePlanInput {
  planCode: string;
  validity?: Validity;
  reason?: string;
}
export interface CreateAdjustmentInput {
  type: AllowanceAdjustment['type'];
  period: AllowancePeriod;
  units: number;
  startsAt?: string;
  endsAt?: string | null;
  reason: string;
}
export interface SetPolicyInput {
  unitLimit: number;
  warningThresholds?: number[];
}

/** Access-request review (M07-A). */
export type AccessRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';
export type AccessRequestFilter = AccessRequestStatus | 'all';
export const ACCESS_REQUEST_FILTERS: readonly AccessRequestFilter[] = ['pending', 'approved', 'rejected', 'cancelled', 'all'];
export const ACCESS_REQUEST_PAGE_SIZE = 20;

export interface AdminAccessRequest {
  id: string;
  userId: string;
  member: { email: string; displayName: string };
  status: AccessRequestStatus;
  requestedPlan: { code: string; name: string };
  currentPlanCode: string;
  message: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
  subscriptionId: string | null;
  createdAt: string;
  decidedAt: string | null;
  updatedAt: string;
}

export interface AccessRequestPage {
  items: AdminAccessRequest[];
  nextCursor: string | null;
}

export interface AccessRequestDecision {
  request: AdminAccessRequest;
  subscription: null | { id: string; planCode: string; startsAt: string; expiresAt: string };
}

export interface ApproveAccessRequestInput {
  validity: Validity;
  note?: string;
}
