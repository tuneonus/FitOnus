import { assertPermission, type Actor } from '../../../../shared/auth/actor.js';
import type { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { AppError, notFound } from '../../../../shared/errors/app-error.js';
import { utcPeriodBounds, type AllowancePeriod, type AllowanceWindow } from '../../domain/allowance.js';
import type { Entitlement } from '../../domain/entitlement.js';
import { addUtcMonths, MAX_VALIDITY_YEARS, normaliseNote, type SubscriptionPlan } from '../../domain/subscription.js';
import type {
  AllowanceAdjustmentRecord,
  AllowancePolicyRecord,
  DailyLedgerRow,
  FeatureWeightRecord,
  MemberSummary,
  PlanPriceRecord,
  SubscriptionAdminRepository,
  WarningRecord,
} from '../admin-ports.js';
import type { Clock, RequestMeta, SubscriptionAuditPort, SubscriptionRepository } from '../ports.js';
import type { AiAllowanceAction, SubscriptionAllowanceService } from '../services/allowance-service.js';
import type { SubscriptionEntitlementService } from './read-subscriptions.js';

/**
 * Administrator use cases (M04) beyond the M02 lifecycle operations: member lookup and details, per-member AI usage,
 * allowance policies, feature weights and per-member adjustments.
 *
 * Every read requires `subscriptions:read`; every write requires `subscriptions:manage`, runs in one transaction
 * serialised per configuration key, and writes its admin_audit_logs row in that same transaction. Entitlements are
 * always resolved on the server: nothing a client sends is trusted as a member's plan.
 */

export interface AdminSubscriptionDeps {
  repo: SubscriptionRepository;
  admin: SubscriptionAdminRepository;
  uow: UnitOfWork;
  entitlements: SubscriptionEntitlementService;
  allowance: SubscriptionAllowanceService;
  audit?: SubscriptionAuditPort;
  clock?: Clock;
}

const DAY_MS = 86_400_000;
export const MAX_USAGE_RANGE_DAYS = 92;
export const MAX_UNIT_LIMIT = 10_000_000;
export const MAX_FEATURE_WEIGHT = 1000;

const validation = (message: string, field: string): AppError =>
  new AppError('validation', 'VALIDATION_FAILED', message, { field });

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const dayStart = (day: string) => new Date(`${day}T00:00:00.000Z`);

abstract class AdminUseCase {
  protected readonly clock: Clock;
  constructor(protected readonly deps: AdminSubscriptionDeps) {
    this.clock = deps.clock ?? (() => new Date());
  }

  protected async requireMember(userId: string): Promise<MemberSummary> {
    const member = await this.deps.admin.findMember(userId);
    if (!member) throw notFound('USER_NOT_FOUND', 'User not found.');
    return member;
  }

  protected async audit(
    actor: Actor,
    action: Parameters<SubscriptionAuditPort['recordAuditLog']>[0]['action'],
    targetUserId: string | null,
    details: Record<string, unknown>,
    meta: RequestMeta,
  ): Promise<void> {
    await this.deps.audit?.recordAuditLog({
      adminId: actor.userId,
      action,
      targetUserId,
      details,
      ipAddress: meta.ip ?? null,
      userAgent: meta.userAgent ?? null,
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------------------------------------------

export interface MemberSubscriptionView {
  member: MemberSummary;
  entitlement: Entitlement;
}

export class LookupMemberByEmailUseCase extends AdminUseCase {
  async execute(actor: Actor, email: string): Promise<MemberSubscriptionView> {
    assertPermission(actor, 'subscriptions:read');
    const member = await this.deps.admin.findMemberByEmail(email.trim());
    if (!member) throw notFound('USER_NOT_FOUND', 'No user has that email address.');
    return { member, entitlement: await this.deps.entitlements.resolve(member.id, this.clock()) };
  }
}

export class GetMemberSubscriptionUseCase extends AdminUseCase {
  async execute(actor: Actor, userId: string): Promise<MemberSubscriptionView> {
    assertPermission(actor, 'subscriptions:read');
    const member = await this.requireMember(userId);
    return { member, entitlement: await this.deps.entitlements.resolve(userId, this.clock()) };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Per-member AI usage
// ---------------------------------------------------------------------------------------------------------------

export interface AllowanceWindowUsageView extends AllowanceWindow {
  unitsUsed: number;
  unitsRemaining: number;
  percentUsed: number;
  resetsAt: Date;
}

export interface FeatureUsageView {
  feature: string;
  requests: number;
  allowanceUnits: number;
  providerRequests: number;
  failedProviderRequests: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  estimatedCostUsd: number;
}

export interface MemberAiUsageView {
  userId: string;
  planCode: string;
  range: { from: string; to: string };
  allowance: { windows: AllowanceWindowUsageView[]; warnings: WarningRecord[] };
  totals: Omit<FeatureUsageView, 'feature'>;
  byFeature: FeatureUsageView[];
  daily: DailyLedgerRow[];
}

/**
 * Requests and allowance units come from the quota ledger (user_ai_usage); provider requests, tokens and cost from
 * provider telemetry (gemini_usage_events). They are reported side by side, not reconciled: a cache hit is a
 * ledger request without a provider request, and one request may make several provider calls.
 */
export class GetMemberAiUsageUseCase extends AdminUseCase {
  async execute(actor: Actor, userId: string, range: { from?: string; to?: string } = {}): Promise<MemberAiUsageView> {
    assertPermission(actor, 'subscriptions:read');
    await this.requireMember(userId);
    const now = this.clock();
    const to = range.to ?? isoDay(now);
    const from = range.from ?? isoDay(utcPeriodBounds('monthly', now).start);
    const spanDays = (dayStart(to).getTime() - dayStart(from).getTime()) / DAY_MS + 1;
    if (spanDays < 1) throw validation('"from" must not be after "to".', 'from');
    if (spanDays > MAX_USAGE_RANGE_DAYS) {
      throw validation(`The range may cover at most ${MAX_USAGE_RANGE_DAYS} days.`, 'from');
    }
    const toExclusive = isoDay(new Date(dayStart(to).getTime() + DAY_MS));

    // Any feature gives the same windows (only the weight differs); coach_chat is just the quote's key.
    const quote = await this.deps.allowance.quote(userId, 'coach_chat', now);
    const [unitsUsed, warnings, daily, provider] = await Promise.all([
      this.deps.admin.unitsInWindows(userId, quote.windows),
      this.deps.admin.warnings(userId, quote.windows.map((w) => w.periodStart), quote.planCode),
      this.deps.admin.dailyLedger(userId, from, toExclusive),
      this.deps.admin.providerUsage(userId, dayStart(from), dayStart(toExclusive)),
    ]);

    const windows = quote.windows.map((w, i) => {
      const used = unitsUsed[i] ?? 0;
      return {
        ...w,
        unitsUsed: used,
        unitsRemaining: Math.max(0, w.unitLimit - used),
        percentUsed: w.unitLimit > 0 ? Math.min(100, Math.round((used / w.unitLimit) * 1000) / 10) : 100,
        resetsAt: dayStart(w.periodEnd),
      };
    });

    const features = new Map<string, FeatureUsageView>();
    const feature = (name: string): FeatureUsageView => {
      let entry = features.get(name);
      if (!entry) {
        entry = {
          feature: name,
          requests: 0,
          allowanceUnits: 0,
          providerRequests: 0,
          failedProviderRequests: 0,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          estimatedCostUsd: 0,
        };
        features.set(name, entry);
      }
      return entry;
    };
    for (const row of daily) {
      const entry = feature(row.action);
      entry.requests += row.requests;
      entry.allowanceUnits += row.allowanceUnits;
    }
    for (const row of provider) {
      const entry = feature(row.feature);
      entry.providerRequests += row.providerRequests;
      entry.failedProviderRequests += row.failedRequests;
      entry.inputTokens += row.inputTokens;
      entry.outputTokens += row.outputTokens;
      entry.cachedTokens += row.cachedTokens;
      entry.estimatedCostUsd += row.estimatedCostUsd;
    }
    const byFeature = [...features.values()].sort((a, b) => a.feature.localeCompare(b.feature));
    const totals = byFeature.reduce(
      (sum, f) => ({
        requests: sum.requests + f.requests,
        allowanceUnits: sum.allowanceUnits + f.allowanceUnits,
        providerRequests: sum.providerRequests + f.providerRequests,
        failedProviderRequests: sum.failedProviderRequests + f.failedProviderRequests,
        inputTokens: sum.inputTokens + f.inputTokens,
        outputTokens: sum.outputTokens + f.outputTokens,
        cachedTokens: sum.cachedTokens + f.cachedTokens,
        estimatedCostUsd: sum.estimatedCostUsd + f.estimatedCostUsd,
      }),
      {
        requests: 0,
        allowanceUnits: 0,
        providerRequests: 0,
        failedProviderRequests: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        estimatedCostUsd: 0,
      },
    );
    totals.estimatedCostUsd = Math.round(totals.estimatedCostUsd * 1e6) / 1e6;
    for (const f of byFeature) f.estimatedCostUsd = Math.round(f.estimatedCostUsd * 1e6) / 1e6;

    return {
      userId,
      planCode: quote.planCode,
      range: { from, to },
      allowance: { windows, warnings },
      totals,
      byFeature,
      daily,
    };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Plans and allowance policies
// ---------------------------------------------------------------------------------------------------------------

export interface PlanCatalogueEntry {
  plan: SubscriptionPlan;
  prices: PlanPriceRecord[];
  allowancePolicies: AllowancePolicyRecord[];
}

export class GetPlanCatalogueUseCase extends AdminUseCase {
  async execute(actor: Actor): Promise<PlanCatalogueEntry[]> {
    assertPermission(actor, 'subscriptions:read');
    const [plans, prices, policies] = await Promise.all([
      this.deps.repo.listPlans(),
      this.deps.admin.listActivePrices(),
      this.deps.admin.listActivePolicies(),
    ]);
    return plans.map((plan) => ({
      plan,
      prices: prices.filter((p) => p.planCode === plan.code),
      allowancePolicies: policies.filter((p) => p.planCode === plan.code),
    }));
  }
}

/** 1-10 distinct whole percentages between 1 and 100, returned ascending. */
export function normaliseThresholds(thresholds: readonly number[]): number[] {
  const sorted = [...new Set(thresholds)].sort((a, b) => a - b);
  if (sorted.length < 1 || sorted.length > 10 || sorted.some((t) => !Number.isInteger(t) || t < 1 || t > 100)) {
    throw validation('Warning thresholds must be 1-10 distinct whole percentages between 1 and 100.', 'warningThresholds');
  }
  return sorted;
}

async function requirePlan(repo: SubscriptionRepository, planCode: string): Promise<SubscriptionPlan> {
  const plan = (await repo.listPlans()).find((p) => p.code === planCode);
  if (!plan) throw notFound('NOT_FOUND', `Plan "${planCode}" does not exist.`);
  return plan;
}

export interface SetAllowancePolicyInput {
  planCode: string;
  period: AllowancePeriod;
  unitLimit: number;
  warningThresholds?: readonly number[];
  isEnforced?: boolean;
}

/** Replaces the plan's active policy for the period (the previous one is kept, inactive, as history). */
export class SetAllowancePolicyUseCase extends AdminUseCase {
  async execute(actor: Actor, input: SetAllowancePolicyInput, meta: RequestMeta = {}): Promise<AllowancePolicyRecord> {
    assertPermission(actor, 'subscriptions:manage');
    if (!Number.isInteger(input.unitLimit) || input.unitLimit < 0 || input.unitLimit > MAX_UNIT_LIMIT) {
      throw validation(`The unit limit must be a whole number between 0 and ${MAX_UNIT_LIMIT}.`, 'unitLimit');
    }
    const thresholds =
      input.warningThresholds === undefined ? undefined : normaliseThresholds(input.warningThresholds);
    if (input.isEnforced !== undefined && typeof input.isEnforced !== 'boolean') {
      throw validation('Enforcement must be a boolean.', 'isEnforced');
    }
    await requirePlan(this.deps.repo, input.planCode);

    return this.deps.uow.run(async () => {
      await this.deps.admin.lockConfiguration(`policy:${input.planCode}:${input.period}`);
      const previous = await this.deps.admin.deactivatePolicy(input.planCode, input.period, actor.userId);
      const policy = await this.deps.admin.insertPolicy({
        planCode: input.planCode,
        period: input.period,
        unitLimit: input.unitLimit,
        ...(thresholds !== undefined || previous
          ? { warningThresholds: thresholds ?? previous!.warningThresholds }
          : {}),
        ...(input.isEnforced !== undefined || previous
          ? { isEnforced: input.isEnforced ?? previous!.isEnforced }
          : {}),
        actorId: actor.userId,
      });
      await this.audit(
        actor,
        'subscription.allowance_policy_set',
        null,
        {
          planCode: input.planCode,
          period: input.period,
          policyId: policy.id,
          unitLimit: policy.unitLimit,
          warningThresholds: policy.warningThresholds,
          isEnforced: policy.isEnforced,
          previous: previous
            ? {
                policyId: previous.id,
                unitLimit: previous.unitLimit,
                warningThresholds: previous.warningThresholds,
                isEnforced: previous.isEnforced,
              }
            : null,
        },
        meta,
      );
      return policy;
    });
  }
}

/** Removes the plan's allowance for the period: only the daily limits apply to it afterwards. */
export class RemoveAllowancePolicyUseCase extends AdminUseCase {
  async execute(
    actor: Actor,
    input: { planCode: string; period: AllowancePeriod },
    meta: RequestMeta = {},
  ): Promise<AllowancePolicyRecord> {
    assertPermission(actor, 'subscriptions:manage');
    await requirePlan(this.deps.repo, input.planCode);
    return this.deps.uow.run(async () => {
      await this.deps.admin.lockConfiguration(`policy:${input.planCode}:${input.period}`);
      const removed = await this.deps.admin.deactivatePolicy(input.planCode, input.period, actor.userId);
      if (!removed) {
        throw notFound('NOT_FOUND', `Plan "${input.planCode}" has no ${input.period} allowance policy.`);
      }
      await this.audit(
        actor,
        'subscription.allowance_policy_remove',
        null,
        { planCode: input.planCode, period: input.period, policyId: removed.id, unitLimit: removed.unitLimit },
        meta,
      );
      return removed;
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Feature weights
// ---------------------------------------------------------------------------------------------------------------

export class ListFeatureWeightsUseCase extends AdminUseCase {
  async execute(actor: Actor): Promise<FeatureWeightRecord[]> {
    assertPermission(actor, 'subscriptions:read');
    return this.deps.admin.listWeights();
  }
}

/** Changes a feature's weight from the next request on; units already charged keep the weight they were charged at. */
export class SetFeatureWeightUseCase extends AdminUseCase {
  async execute(
    actor: Actor,
    input: { action: AiAllowanceAction; units: number },
    meta: RequestMeta = {},
  ): Promise<FeatureWeightRecord> {
    assertPermission(actor, 'subscriptions:manage');
    if (!Number.isInteger(input.units) || input.units < 0 || input.units > MAX_FEATURE_WEIGHT) {
      throw validation(`The weight must be a whole number between 0 and ${MAX_FEATURE_WEIGHT}.`, 'units');
    }
    return this.deps.uow.run(async () => {
      await this.deps.admin.lockConfiguration(`weight:${input.action}`);
      const previous = await this.deps.admin.deactivateWeight(input.action);
      const weight = await this.deps.admin.insertWeight(input.action, input.units, actor.userId);
      await this.audit(
        actor,
        'subscription.feature_weight_set',
        null,
        { action: input.action, units: weight.units, weightId: weight.id, previousUnits: previous?.units ?? null },
        meta,
      );
      return weight;
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Per-member adjustments (bonus units and overrides)
// ---------------------------------------------------------------------------------------------------------------

export class ListAllowanceAdjustmentsUseCase extends AdminUseCase {
  async execute(actor: Actor, userId: string): Promise<AllowanceAdjustmentRecord[]> {
    assertPermission(actor, 'subscriptions:read');
    await this.requireMember(userId);
    return this.deps.admin.listAdjustments(userId);
  }
}

export interface CreateAdjustmentInput {
  userId: string;
  adjustmentType: 'bonus' | 'override';
  period: AllowancePeriod;
  units: number;
  startsAt?: Date;
  endsAt?: Date | null;
  reason: string;
}

export class CreateAllowanceAdjustmentUseCase extends AdminUseCase {
  async execute(actor: Actor, input: CreateAdjustmentInput, meta: RequestMeta = {}): Promise<AllowanceAdjustmentRecord> {
    assertPermission(actor, 'subscriptions:manage');
    const reason = normaliseNote(input.reason, 'reason', true)!;
    const now = this.clock();
    const startsAt = input.startsAt ?? now;
    const endsAt = input.endsAt ?? null;
    if (!Number.isInteger(input.units) || input.units < 0 || input.units > MAX_UNIT_LIMIT) {
      throw validation(`Units must be a whole number between 0 and ${MAX_UNIT_LIMIT}.`, 'units');
    }
    if (input.adjustmentType === 'bonus' && input.units === 0) throw validation('A bonus must add at least 1 unit.', 'units');
    if (input.adjustmentType === 'bonus' && !endsAt) throw validation('A bonus must have an end date.', 'endsAt');
    if (endsAt && endsAt.getTime() <= Math.max(startsAt.getTime(), now.getTime())) {
      throw validation('The end date must be after the start date and in the future.', 'endsAt');
    }
    const horizon = addUtcMonths(now, MAX_VALIDITY_YEARS * 12).getTime();
    if (startsAt.getTime() > horizon || (endsAt && endsAt.getTime() > horizon)) {
      throw validation(`Dates cannot be more than ${MAX_VALIDITY_YEARS} years ahead.`, 'endsAt');
    }
    await this.requireMember(input.userId);

    return this.deps.uow.run(async () => {
      const adjustment = await this.deps.admin.insertAdjustment({
        userId: input.userId,
        adjustmentType: input.adjustmentType,
        period: input.period,
        unitAmount: input.units,
        startsAt,
        endsAt,
        reason,
        actorId: actor.userId,
      });
      await this.audit(
        actor,
        'subscription.allowance_adjustment_create',
        input.userId,
        {
          adjustmentId: adjustment.id,
          adjustmentType: adjustment.adjustmentType,
          period: adjustment.period,
          units: adjustment.unitAmount,
          startsAt: adjustment.startsAt.toISOString(),
          endsAt: adjustment.endsAt?.toISOString() ?? null,
          reason,
        },
        meta,
      );
      return adjustment;
    });
  }
}

export class RevokeAllowanceAdjustmentUseCase extends AdminUseCase {
  async execute(
    actor: Actor,
    input: { userId: string; adjustmentId: string; reason?: string | null },
    meta: RequestMeta = {},
  ): Promise<AllowanceAdjustmentRecord> {
    assertPermission(actor, 'subscriptions:manage');
    const reason = normaliseNote(input.reason, 'reason');
    await this.requireMember(input.userId);
    return this.deps.uow.run(async () => {
      const revoked = await this.deps.admin.revokeAdjustment(input.userId, input.adjustmentId, actor.userId, this.clock());
      if (!revoked) throw notFound('NOT_FOUND', 'This member has no active adjustment with that id.');
      await this.audit(
        actor,
        'subscription.allowance_adjustment_revoke',
        input.userId,
        {
          adjustmentId: revoked.id,
          adjustmentType: revoked.adjustmentType,
          period: revoked.period,
          units: revoked.unitAmount,
          reason,
        },
        meta,
      );
      return revoked;
    });
  }
}
