/**
 * Member subscription and AI allowance shapes: a subset of the M06 member API (backend/docs/subscriptions.md).
 * A backend without these routes answers 404, which reads resolve to `{ available: false }`; the screens then show
 * an explicit "not available yet" state instead of mock data.
 */

export type PlanCode = 'free' | 'plus' | 'pro';
export type BillingPeriod = 'monthly' | 'yearly';
export type AllowancePeriod = 'daily' | 'weekly' | 'monthly';

export type PlanPrice = {
  billingPeriod: BillingPeriod;
  currency: string;
  /** Integer minor units (paise). */
  amountMinor: number;
};

export type PlanAllowance = {
  period: AllowancePeriod;
  /** Weighted units per window; null when the plan has no policy for this window. */
  unitLimit: number | null;
  warningThresholds?: number[] | undefined;
};

export type SubscriptionPlan = {
  code: PlanCode;
  name: string;
  description: string | null;
  tierRank: number;
  isDefault: boolean;
  prices: PlanPrice[];
  allowances?: PlanAllowance[] | undefined;
  isCurrent?: boolean | undefined;
};

export type PlansResponse = { currentPlanCode?: string | undefined; plans: SubscriptionPlan[] };

export type SubscriptionStatus = 'active' | 'in_grace_period' | 'on_hold' | 'paused' | 'expired';

/** Why the live subscription does or does not grant access at `asOf`; `elapsed` is past expiry but not yet swept. */
export type AccessState = 'active' | 'grace_period' | 'not_started' | 'on_hold' | 'paused' | 'elapsed';

export type MemberSubscription = {
  asOf?: string | undefined;
  plan: { code: PlanCode; name: string; tierRank: number };
  source?: 'subscription' | 'default' | undefined;
  isComplimentary?: boolean | undefined;
  /** Null on the default plan. */
  accessExpiresAt?: string | null | undefined;
  daysRemaining?: number | null | undefined;
  /** The live subscription, even when it grants no access; null when there is none (revoked or never granted). */
  subscription: null | {
    status: SubscriptionStatus;
    accessState?: AccessState | undefined;
    grantType: 'complimentary' | 'paid' | 'trial';
    provider: 'manual' | 'revenuecat' | 'razorpay';
    billingPeriod: BillingPeriod | 'custom';
    startsAt: string;
    expiresAt: string;
    autoRenew: boolean;
    cancelledAt?: string | null | undefined;
  };
};

export type AllowanceWindow = {
  period: AllowancePeriod;
  periodStart: string;
  /** ISO timestamp (UTC) when this window resets. */
  resetsAt: string;
  /** Null when no allowance policy is set for this window. */
  unitLimit: number | null;
  unitsUsed: number;
  unitsRemaining: number | null;
  /** Server verdict: the next charged request would be refused (AI_ALLOWANCE_EXCEEDED). */
  exhausted?: boolean | undefined;
  warningThresholds?: number[] | undefined;
  thresholdsReached?: number[] | undefined;
};

export type FeatureUsage = { feature: string; label?: string | undefined; requests?: number | undefined; unitsUsed: number };

export type AiUsage = {
  asOf?: string | undefined;
  planCode?: string | undefined;
  windows: AllowanceWindow[];
  featureWeights?: { feature: string; units: number }[] | undefined;
  byFeature: FeatureUsage[] | null;
};

/** A billing record (0037 `billing_records`); admin grants appear as `complimentary` records of ₹0. */
export type BillingRecord = {
  id: string;
  recordType: 'payment' | 'refund' | 'complimentary' | 'adjustment';
  /** Free text on the server; unknown values render as "Void". */
  status: 'pending' | 'succeeded' | 'failed' | 'refunded' | 'partially_refunded' | 'void' | (string & {});
  provider: 'manual' | 'revenuecat' | 'razorpay';
  planCode: string | null;
  planName?: string | null | undefined;
  billingPeriod?: BillingPeriod | 'custom' | null | undefined;
  currency: string;
  amountMinor: number;
  taxMinor?: number | undefined;
  refundedMinor?: number | undefined;
  periodStart: string | null;
  periodEnd: string | null;
  description: string | null;
  occurredAt: string;
};

export type BillingHistoryPage = { items: BillingRecord[]; nextCursor: string | null };

/** A member read either returned data or the endpoint is not deployed yet. */
export type Availability<T> = { available: true; data: T } | { available: false };

export type AccessRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

/** A member's request for a higher plan (M07-A, member view). */
export type AccessRequest = {
  id: string;
  status: AccessRequestStatus;
  requestedPlan: { code: string; name: string };
  /** The plan the member had when asking. */
  currentPlanCode: string;
  message: string | null;
  /** The administrator's reason, only when rejected. */
  rejectionReason: string | null;
  createdAt: string;
  /** Approval, rejection or cancellation time. */
  decidedAt: string | null;
};

export type AccessRequestList = { items: AccessRequest[] };
