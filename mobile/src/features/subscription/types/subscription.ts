/**
 * Member subscription and AI allowance shapes.
 *
 * These mirror the contract proposed to the Monetization backend owner (M01 schema, M06 member APIs). The member
 * endpoints do not exist yet; until they do, every read resolves to `{ available: false }` and the screens show an
 * explicit "not available yet" state instead of mock data.
 */

export type PlanCode = 'free' | 'plus' | 'pro';
export type BillingPeriod = 'monthly' | 'yearly';
export type AllowancePeriod = 'weekly' | 'monthly';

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
};

export type SubscriptionPlan = {
  code: PlanCode;
  name: string;
  description: string | null;
  tierRank: number;
  isDefault: boolean;
  prices: PlanPrice[];
  allowances?: PlanAllowance[] | undefined;
};

export type SubscriptionStatus = 'active' | 'in_grace_period' | 'on_hold' | 'paused' | 'expired' | 'revoked' | 'superseded';

export type MemberSubscription = {
  plan: { code: PlanCode; name: string; tierRank: number };
  /** Null when the member is on the default (Free) plan. */
  subscription: null | {
    status: SubscriptionStatus;
    grantType: 'complimentary' | 'paid' | 'trial';
    provider: 'manual' | 'revenuecat' | 'razorpay';
    billingPeriod: BillingPeriod | 'custom';
    startsAt: string;
    expiresAt: string;
    autoRenew: boolean;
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
};

export type FeatureUsage = { feature: string; label?: string | undefined; unitsUsed: number };

export type AiUsage = {
  windows: AllowanceWindow[];
  byFeature: FeatureUsage[] | null;
};

/** A billing record (0037 `billing_records`); admin grants appear as `complimentary` records of ₹0. */
export type BillingRecord = {
  id: string;
  recordType: 'payment' | 'refund' | 'complimentary' | 'adjustment';
  status: 'pending' | 'succeeded' | 'failed' | 'refunded' | 'partially_refunded' | 'void';
  provider: 'manual' | 'revenuecat' | 'razorpay';
  planCode: PlanCode | null;
  planName?: string | undefined;
  billingPeriod?: BillingPeriod | 'custom' | null | undefined;
  currency: string;
  amountMinor: number;
  refundedMinor?: number | undefined;
  periodStart: string | null;
  periodEnd: string | null;
  description: string | null;
  occurredAt: string;
};

export type BillingHistoryPage = { items: BillingRecord[]; nextCursor: string | null };

/** A member read either returned data or the endpoint is not deployed yet. */
export type Availability<T> = { available: true; data: T } | { available: false };
