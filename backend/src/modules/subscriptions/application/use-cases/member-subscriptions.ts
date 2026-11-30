import type { Actor } from '../../../../shared/auth/actor.js';
import { AppError } from '../../../../shared/errors/app-error.js';
import {
  ALLOWANCE_PERIODS,
  utcPeriodBounds,
  type AllowancePeriod,
} from '../../domain/allowance.js';
import type { Entitlement } from '../../domain/entitlement.js';
import { grantsAccess, hasElapsed, type Subscription, type SubscriptionPlan } from '../../domain/subscription.js';
import type { PlanPriceRecord, SubscriptionAdminRepository } from '../admin-ports.js';
import type { BillingRecordView, Clock, SubscriptionRepository } from '../ports.js';
import {
  AI_ALLOWANCE_ACTIONS,
  configuredUnitWeight,
  type AiAllowanceAction,
  type SubscriptionAllowanceService,
} from '../services/allowance-service.js';
import type { SubscriptionEntitlementService } from './read-subscriptions.js';

/**
 * Member read APIs (Monetization M06). Every use case reads only the calling member's own data: the user id comes
 * from the authenticated actor, never from the request. Plans, expiry and allowances are resolved by the same
 * entitlement and allowance services the AI quota uses, so what a member sees is what is enforced.
 *
 * `reads` is the M04 repository; only its plain catalogue and usage reads are used here (no member lookup, no
 * writes).
 */
export interface MemberSubscriptionDeps {
  repo: SubscriptionRepository;
  reads: Pick<
    SubscriptionAdminRepository,
    'listActivePrices' | 'listActivePolicies' | 'listWeights' | 'unitsInWindows' | 'dailyLedger'
  >;
  entitlements: SubscriptionEntitlementService;
  allowance: SubscriptionAllowanceService;
  clock?: Clock;
}

const DAY_MS = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const dayStart = (day: string) => new Date(`${day}T00:00:00.000Z`);

abstract class MemberUseCase {
  protected readonly clock: Clock;
  constructor(protected readonly deps: MemberSubscriptionDeps) {
    this.clock = deps.clock ?? (() => new Date());
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------------------------------------------

export interface MemberPlanAllowance {
  period: AllowancePeriod;
  /** null: the plan has no policy for this period (no enforced cap; separate daily request-abuse limits still apply). */
  unitLimit: number | null;
  warningThresholds: number[];
}

export interface MemberPlanView {
  plan: SubscriptionPlan;
  prices: Pick<PlanPriceRecord, 'billingPeriod' | 'currency' | 'amountMinor'>[];
  allowances: MemberPlanAllowance[];
  isCurrent: boolean;
}

export interface MemberPlansView {
  currentPlanCode: string;
  plans: MemberPlanView[];
}

/** Active plans (tier order) with active prices and the configured allowance per period; nothing is invented. */
export class ListMemberPlansUseCase extends MemberUseCase {
  async execute(actor: Actor): Promise<MemberPlansView> {
    const [plans, prices, policies, entitlement] = await Promise.all([
      this.deps.repo.listPlans(),
      this.deps.reads.listActivePrices(),
      this.deps.reads.listActivePolicies(),
      this.deps.entitlements.resolve(actor.userId, this.clock()),
    ]);
    return {
      currentPlanCode: entitlement.plan.code,
      plans: plans
        .filter((plan) => plan.isActive || plan.code === entitlement.plan.code)
        .map((plan) => ({
          plan,
          prices: prices
            .filter((p) => p.planCode === plan.code)
            .map(({ billingPeriod, currency, amountMinor }) => ({ billingPeriod, currency, amountMinor })),
          allowances: ALLOWANCE_PERIODS.map((period) => {
            const policy = policies.find((p) => p.planCode === plan.code && p.period === period);
            return {
              period,
              unitLimit: policy && policy.isEnforced !== false ? policy.unitLimit : null,
              warningThresholds: policy && policy.isEnforced !== false ? [...policy.warningThresholds] : [],
            };
          }),
          isCurrent: plan.code === entitlement.plan.code,
        })),
    };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Current subscription
// ---------------------------------------------------------------------------------------------------------------

/**
 * Why the live subscription does or does not grant access right now. `elapsed`: past `expiresAt` but not yet swept
 * to `expired`; it grants nothing.
 */
export type AccessState = 'active' | 'grace_period' | 'not_started' | 'on_hold' | 'paused' | 'elapsed';

export interface MemberSubscriptionStatusView {
  asOf: Date;
  entitlement: Entitlement;
  /** True when current access comes from an administrator's complimentary grant. */
  isComplimentary: boolean;
  /** Whole days until access ends, rounded up; null on the default plan. */
  daysRemaining: number | null;
  accessState: AccessState | null;
}

export function accessStateOf(subscription: Subscription, now: Date): AccessState {
  if (hasElapsed(subscription, now)) return 'elapsed';
  if (subscription.status === 'on_hold') return 'on_hold';
  if (subscription.status === 'paused') return 'paused';
  if (subscription.startsAt.getTime() > now.getTime()) return 'not_started';
  return subscription.status === 'in_grace_period' ? 'grace_period' : 'active';
}

export class GetMySubscriptionUseCase extends MemberUseCase {
  async execute(actor: Actor): Promise<MemberSubscriptionStatusView> {
    const now = this.clock();
    const entitlement = await this.deps.entitlements.resolve(actor.userId, now);
    const sub = entitlement.subscription;
    const granting = entitlement.source === 'subscription' && sub !== null && grantsAccess(sub, now);
    return {
      asOf: now,
      entitlement,
      isComplimentary: granting && sub.grantType === 'complimentary',
      daysRemaining: entitlement.accessExpiresAt
        ? Math.max(0, Math.ceil((entitlement.accessExpiresAt.getTime() - now.getTime()) / DAY_MS))
        : null,
      accessState: sub ? accessStateOf(sub, now) : null,
    };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// AI allowance
// ---------------------------------------------------------------------------------------------------------------

export interface MemberAllowanceWindowView {
  period: AllowancePeriod;
  periodStart: string;
  periodEnd: string;
  resetsAt: Date;
  /** null: no limit for this period on the member's plan (usage is still reported). */
  unitLimit: number | null;
  unitsUsed: number;
  unitsRemaining: number | null;
  percentUsed: number | null;
  warningThresholds: number[];
  /** Thresholds the current usage has reached, ascending. */
  thresholdsReached: number[];
  exhausted: boolean;
}

export interface MemberAiAllowanceView {
  asOf: Date;
  planCode: string;
  /** Daily, weekly and monthly; disabled periods still report consumption. */
  windows: MemberAllowanceWindowView[];
  /** Units each AI request costs now. */
  featureWeights: { feature: AiAllowanceAction; units: number }[];
  /** Requests and units per feature in the current monthly window. */
  byFeature: { feature: AiAllowanceAction; requests: number; unitsUsed: number }[];
}

export class GetMyAiAllowanceUseCase extends MemberUseCase {
  async execute(actor: Actor): Promise<MemberAiAllowanceView> {
    const userId = actor.userId;
    const now = this.clock();
    // The quote resolves plan, policies and adjustments exactly as the AI quota does; the feature only sets the
    // weight, which is not used here.
    const quote = await this.deps.allowance.quote(userId, 'coach_chat', now);
    const bounds = ALLOWANCE_PERIODS.map((period) => {
      const window = quote.windows.find((w) => w.period === period);
      if (window) return { period, periodStart: window.periodStart, periodEnd: window.periodEnd, window };
      const { start, end } = utcPeriodBounds(period, now);
      return { period, periodStart: isoDay(start), periodEnd: isoDay(end), window: null };
    });
    const monthly = bounds.find((b) => b.period === 'monthly')!;
    const [unitsUsed, weights, ledger] = await Promise.all([
      this.deps.reads.unitsInWindows(userId, bounds),
      this.deps.reads.listWeights(),
      this.deps.reads.dailyLedger(userId, monthly.periodStart, monthly.periodEnd),
    ]);

    const windows = bounds.map(({ period, periodStart, periodEnd, window }, i) => {
      const used = unitsUsed[i] ?? 0;
      const limit = window ? window.unitLimit : null;
      const thresholds = window ? [...window.warningThresholds].sort((a, b) => a - b) : [];
      return {
        period,
        periodStart,
        periodEnd,
        resetsAt: dayStart(periodEnd),
        unitLimit: limit,
        unitsUsed: used,
        unitsRemaining: limit === null ? null : Math.max(0, limit - used),
        percentUsed:
          limit === null ? null : limit > 0 ? Math.min(100, Math.round((used / limit) * 1000) / 10) : 100,
        warningThresholds: thresholds,
        // Integer comparison, so a threshold is never reached early by rounding.
        thresholdsReached: limit === null ? [] : thresholds.filter((t) => used * 100 >= t * limit),
        exhausted: limit !== null && used >= limit,
      };
    });

    const byFeature = new Map<AiAllowanceAction, { feature: AiAllowanceAction; requests: number; unitsUsed: number }>();
    for (const row of ledger) {
      const entry = byFeature.get(row.action) ?? { feature: row.action, requests: 0, unitsUsed: 0 };
      entry.requests += row.requests;
      entry.unitsUsed += row.allowanceUnits;
      byFeature.set(row.action, entry);
    }

    return {
      asOf: now,
      planCode: quote.planCode,
      windows,
      featureWeights: AI_ALLOWANCE_ACTIONS.map((feature) => ({
        feature,
        units: configuredUnitWeight(weights.find((w) => w.action === feature && w.isActive)?.units),
      })),
      byFeature: [...byFeature.values()].sort((a, b) => a.feature.localeCompare(b.feature)),
    };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Billing history
// ---------------------------------------------------------------------------------------------------------------

export const BILLING_PAGE_DEFAULT = 20;
export const BILLING_PAGE_MAX = 50;

export interface MemberBillingPage {
  items: (BillingRecordView & { planName: string | null })[];
  nextCursor: string | null;
}

/** Newest first. The cursor is the id of the last record of the previous page and must be one of the member's. */
export class GetMyBillingHistoryUseCase extends MemberUseCase {
  async execute(actor: Actor, input: { cursor?: string | null; limit?: number } = {}): Promise<MemberBillingPage> {
    const limit = Math.min(Math.max(input.limit ?? BILLING_PAGE_DEFAULT, 1), BILLING_PAGE_MAX);
    const rows = await this.deps.repo.listBillingRecordsPage(actor.userId, limit + 1, input.cursor ?? null);
    if (rows === null) {
      throw new AppError('validation', 'VALIDATION_FAILED', 'The cursor is not valid.', { field: 'cursor' });
    }
    const items = rows.slice(0, limit);
    return { items, nextCursor: rows.length > limit ? items[items.length - 1]!.id : null };
  }
}
