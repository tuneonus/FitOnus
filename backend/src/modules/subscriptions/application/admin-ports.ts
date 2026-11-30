import type { AllowancePeriod } from '../domain/allowance.js';
import type { AiAllowanceAction } from './services/allowance-service.js';

/** The member an administrator is looking at (from users; never from the client). */
export interface MemberSummary {
  id: string;
  email: string;
  displayName: string;
  role: string;
  status: string;
  createdAt: Date;
}

export interface AllowancePolicyRecord {
  id: string;
  planCode: string;
  period: AllowancePeriod;
  unitLimit: number;
  warningThresholds: number[];
  isEnforced: boolean;
  isActive: boolean;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PlanPriceRecord {
  id: string;
  planCode: string;
  billingPeriod: 'monthly' | 'yearly';
  currency: string;
  amountMinor: number;
}

export interface FeatureWeightRecord {
  id: string;
  action: AiAllowanceAction;
  units: number;
  isActive: boolean;
  deactivatedAt: Date | null;
  createdBy: string | null;
  createdAt: Date;
}

export interface AllowanceAdjustmentRecord {
  id: string;
  userId: string;
  adjustmentType: 'bonus' | 'override';
  period: AllowancePeriod;
  unitAmount: number;
  startsAt: Date;
  endsAt: Date | null;
  reason: string;
  createdBy: string | null;
  revokedAt: Date | null;
  revokedBy: string | null;
  createdAt: Date;
}

export interface DailyLedgerRow {
  date: string;
  action: AiAllowanceAction;
  requests: number;
  allowanceUnits: number;
}

export interface ProviderUsageRow {
  feature: string;
  providerRequests: number;
  failedRequests: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  estimatedCostUsd: number;
}

export interface WarningRecord {
  period: AllowancePeriod;
  periodStart: string;
  threshold: number;
  deliveredAt: Date;
}

/** Administrator reads and writes for subscriptions and AI allowances (M04). */
export interface SubscriptionAdminRepository {
  findMemberByEmail(email: string): Promise<MemberSummary | null>;
  findMember(userId: string): Promise<MemberSummary | null>;

  listActivePrices(): Promise<PlanPriceRecord[]>;
  listActivePolicies(): Promise<AllowancePolicyRecord[]>;
  /** Serialises changes to one configuration key until the transaction ends. Must run inside a unit of work. */
  lockConfiguration(key: string): Promise<void>;
  deactivatePolicy(planCode: string, period: AllowancePeriod, actorId: string): Promise<AllowancePolicyRecord | null>;
  insertPolicy(input: {
    planCode: string;
    period: AllowancePeriod;
    unitLimit: number;
    warningThresholds?: readonly number[];
    isEnforced?: boolean;
    actorId: string;
  }): Promise<AllowancePolicyRecord>;

  listWeights(): Promise<FeatureWeightRecord[]>;
  deactivateWeight(action: AiAllowanceAction): Promise<FeatureWeightRecord | null>;
  insertWeight(action: AiAllowanceAction, units: number, actorId: string): Promise<FeatureWeightRecord>;

  listAdjustments(userId: string): Promise<AllowanceAdjustmentRecord[]>;
  insertAdjustment(input: {
    userId: string;
    adjustmentType: 'bonus' | 'override';
    period: AllowancePeriod;
    unitAmount: number;
    startsAt: Date;
    endsAt: Date | null;
    reason: string;
    actorId: string;
  }): Promise<AllowanceAdjustmentRecord>;
  /** Revokes a member's adjustment that is not yet revoked; null when there is none. */
  revokeAdjustment(userId: string, adjustmentId: string, actorId: string, now: Date): Promise<AllowanceAdjustmentRecord | null>;

  /** Ledger rows for UTC days [fromDay, toDayExclusive). */
  dailyLedger(userId: string, fromDay: string, toDayExclusive: string): Promise<DailyLedgerRow[]>;
  /** Allowance units charged in each window [start, end), in the given order. */
  unitsInWindows(userId: string, windows: readonly { periodStart: string; periodEnd: string }[]): Promise<number[]>;
  /** Provider telemetry (tokens, cost) per feature for [from, to). */
  providerUsage(userId: string, from: Date, to: Date): Promise<ProviderUsageRow[]>;
  /** Recorded crossings of the given windows on the given (current) plan. */
  warnings(userId: string, periodStarts: readonly string[], planCode: string): Promise<WarningRecord[]>;
}
