import type { SqlExecutor } from '../../../database/transaction.js';
import type {
  AllowanceAdjustmentRecord,
  AllowancePolicyRecord,
  DailyLedgerRow,
  FeatureWeightRecord,
  MemberSummary,
  PlanPriceRecord,
  ProviderUsageRow,
  SubscriptionAdminRepository,
  WarningRecord,
} from '../application/admin-ports.js';
import type { AiAllowanceAction } from '../application/services/allowance-service.js';
import type { AllowancePeriod } from '../domain/allowance.js';

/**
 * Administrator reads and writes over the 0037 tables. Usage reads also cover user_ai_usage (the AI quota ledger)
 * and gemini_usage_events (provider telemetry); both are read-only here.
 */

interface MemberRow {
  id: string;
  email: string;
  display_name: string;
  role: string;
  status: string;
  created_at: Date;
}

interface PolicyRow {
  id: string;
  plan_code: string;
  period: AllowancePeriod;
  unit_limit: number;
  warning_thresholds: number[];
  is_enforced: boolean;
  is_active: boolean;
  created_by: string | null;
  updated_by: string | null;
  created_at: Date;
  updated_at: Date;
}

interface WeightRow {
  id: string;
  action_type: AiAllowanceAction;
  units: number;
  is_active: boolean;
  deactivated_at: Date | null;
  created_by: string | null;
  created_at: Date;
}

interface AdjustmentRow {
  id: string;
  user_id: string;
  adjustment_type: 'bonus' | 'override';
  period: AllowancePeriod;
  unit_amount: number;
  starts_at: Date;
  ends_at: Date | null;
  reason: string;
  created_by: string | null;
  revoked_at: Date | null;
  revoked_by: string | null;
  created_at: Date;
}

const MEMBER_COLUMNS = 'id, email, display_name, role, status, created_at';
const POLICY_COLUMNS =
  'id, plan_code, period, unit_limit, warning_thresholds, is_enforced, is_active, created_by, updated_by, created_at, updated_at';
const WEIGHT_COLUMNS = 'id, action_type, units, is_active, deactivated_at, created_by, created_at';
const ADJUSTMENT_COLUMNS =
  'id, user_id, adjustment_type, period, unit_amount, starts_at, ends_at, reason, created_by, revoked_at, revoked_by, created_at';

const toMember = (r: MemberRow): MemberSummary => ({
  id: r.id,
  email: r.email,
  displayName: r.display_name,
  role: r.role,
  status: r.status,
  createdAt: r.created_at,
});

const toPolicy = (r: PolicyRow): AllowancePolicyRecord => ({
  id: r.id,
  planCode: r.plan_code,
  period: r.period,
  unitLimit: r.unit_limit,
  warningThresholds: [...r.warning_thresholds].sort((a, b) => a - b),
  isEnforced: r.is_enforced,
  isActive: r.is_active,
  createdBy: r.created_by,
  updatedBy: r.updated_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toWeight = (r: WeightRow): FeatureWeightRecord => ({
  id: r.id,
  action: r.action_type,
  units: r.units,
  isActive: r.is_active,
  deactivatedAt: r.deactivated_at,
  createdBy: r.created_by,
  createdAt: r.created_at,
});

const toAdjustment = (r: AdjustmentRow): AllowanceAdjustmentRecord => ({
  id: r.id,
  userId: r.user_id,
  adjustmentType: r.adjustment_type,
  period: r.period,
  unitAmount: r.unit_amount,
  startsAt: r.starts_at,
  endsAt: r.ends_at,
  reason: r.reason,
  createdBy: r.created_by,
  revokedAt: r.revoked_at,
  revokedBy: r.revoked_by,
  createdAt: r.created_at,
});

export class PgSubscriptionAdminRepository implements SubscriptionAdminRepository {
  constructor(private readonly db: SqlExecutor) {}

  async findMemberByEmail(email: string): Promise<MemberSummary | null> {
    const { rows } = await this.db.query<MemberRow>(
      `SELECT ${MEMBER_COLUMNS} FROM users WHERE lower(email) = lower($1) LIMIT 1`,
      [email],
    );
    return rows[0] ? toMember(rows[0]) : null;
  }

  async findMember(userId: string): Promise<MemberSummary | null> {
    const { rows } = await this.db.query<MemberRow>(`SELECT ${MEMBER_COLUMNS} FROM users WHERE id = $1`, [userId]);
    return rows[0] ? toMember(rows[0]) : null;
  }

  async listActivePrices(): Promise<PlanPriceRecord[]> {
    const { rows } = await this.db.query<{
      id: string;
      plan_code: string;
      billing_period: 'monthly' | 'yearly';
      currency: string;
      amount_minor: string;
    }>(
      `SELECT id, plan_code, billing_period, currency, amount_minor
         FROM subscription_plan_prices WHERE is_active ORDER BY plan_code, billing_period, currency`,
    );
    return rows.map((r) => ({
      id: r.id,
      planCode: r.plan_code,
      billingPeriod: r.billing_period,
      currency: r.currency,
      amountMinor: Number(r.amount_minor),
    }));
  }

  async listActivePolicies(): Promise<AllowancePolicyRecord[]> {
    const { rows } = await this.db.query<PolicyRow>(
      `SELECT ${POLICY_COLUMNS} FROM ai_allowance_policies WHERE is_active ORDER BY plan_code, period`,
    );
    return rows.map(toPolicy);
  }

  async lockConfiguration(key: string): Promise<void> {
    await this.db.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`subscription-config:${key}`]);
  }

  async deactivatePolicy(
    planCode: string,
    period: AllowancePeriod,
    actorId: string,
  ): Promise<AllowancePolicyRecord | null> {
    const { rows } = await this.db.query<PolicyRow>(
      `UPDATE ai_allowance_policies SET is_active = false, updated_by = $3, updated_at = now()
        WHERE plan_code = $1 AND period = $2 AND is_active
        RETURNING ${POLICY_COLUMNS}`,
      [planCode, period, actorId],
    );
    return rows[0] ? toPolicy(rows[0]) : null;
  }

  async insertPolicy(input: {
    planCode: string;
    period: AllowancePeriod;
    unitLimit: number;
    warningThresholds?: readonly number[];
    isEnforced?: boolean;
    actorId: string;
  }): Promise<AllowancePolicyRecord> {
    const values: unknown[] = [input.planCode, input.period, input.unitLimit, input.actorId];
    const thresholdsSql =
      input.warningThresholds === undefined
        ? 'DEFAULT'
        : `$${values.push(input.warningThresholds)}::smallint[]`;
    const enforcementSql =
      input.isEnforced === undefined ? 'DEFAULT' : `$${values.push(input.isEnforced)}::boolean`;
    const { rows } = await this.db.query<PolicyRow>(
      `INSERT INTO ai_allowance_policies (plan_code, period, unit_limit, warning_thresholds, is_enforced, created_by, updated_by)
       VALUES ($1, $2, $3, ${thresholdsSql}, ${enforcementSql}, $4, $4)
       RETURNING ${POLICY_COLUMNS}`,
      values,
    );
    return toPolicy(rows[0]!);
  }

  async listWeights(): Promise<FeatureWeightRecord[]> {
    const { rows } = await this.db.query<WeightRow>(
      `SELECT ${WEIGHT_COLUMNS} FROM ai_feature_unit_weights ORDER BY action_type, created_at DESC`,
    );
    return rows.map(toWeight);
  }

  async deactivateWeight(action: AiAllowanceAction): Promise<FeatureWeightRecord | null> {
    const { rows } = await this.db.query<WeightRow>(
      `UPDATE ai_feature_unit_weights SET is_active = false, deactivated_at = now()
        WHERE action_type = $1 AND is_active
        RETURNING ${WEIGHT_COLUMNS}`,
      [action],
    );
    return rows[0] ? toWeight(rows[0]) : null;
  }

  async insertWeight(action: AiAllowanceAction, units: number, actorId: string): Promise<FeatureWeightRecord> {
    const { rows } = await this.db.query<WeightRow>(
      `INSERT INTO ai_feature_unit_weights (action_type, units, created_by) VALUES ($1, $2, $3)
       RETURNING ${WEIGHT_COLUMNS}`,
      [action, units, actorId],
    );
    return toWeight(rows[0]!);
  }

  async listAdjustments(userId: string): Promise<AllowanceAdjustmentRecord[]> {
    const { rows } = await this.db.query<AdjustmentRow>(
      `SELECT ${ADJUSTMENT_COLUMNS} FROM user_ai_allowance_adjustments
        WHERE user_id = $1 ORDER BY created_at DESC, id`,
      [userId],
    );
    return rows.map(toAdjustment);
  }

  async insertAdjustment(input: {
    userId: string;
    adjustmentType: 'bonus' | 'override';
    period: AllowancePeriod;
    unitAmount: number;
    startsAt: Date;
    endsAt: Date | null;
    reason: string;
    actorId: string;
  }): Promise<AllowanceAdjustmentRecord> {
    const { rows } = await this.db.query<AdjustmentRow>(
      `INSERT INTO user_ai_allowance_adjustments
         (user_id, adjustment_type, period, unit_amount, starts_at, ends_at, reason, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING ${ADJUSTMENT_COLUMNS}`,
      [
        input.userId,
        input.adjustmentType,
        input.period,
        input.unitAmount,
        input.startsAt,
        input.endsAt,
        input.reason,
        input.actorId,
      ],
    );
    return toAdjustment(rows[0]!);
  }

  async revokeAdjustment(
    userId: string,
    adjustmentId: string,
    actorId: string,
    now: Date,
  ): Promise<AllowanceAdjustmentRecord | null> {
    const { rows } = await this.db.query<AdjustmentRow>(
      `UPDATE user_ai_allowance_adjustments SET revoked_at = $4, revoked_by = $3
        WHERE id = $2 AND user_id = $1 AND revoked_at IS NULL
        RETURNING ${ADJUSTMENT_COLUMNS}`,
      [userId, adjustmentId, actorId, now],
    );
    return rows[0] ? toAdjustment(rows[0]) : null;
  }

  async dailyLedger(userId: string, fromDay: string, toDayExclusive: string): Promise<DailyLedgerRow[]> {
    const { rows } = await this.db.query<{
      date: string;
      action_type: AiAllowanceAction;
      request_count: number;
      allowance_units: number;
    }>(
      `SELECT usage_date::text AS date, action_type, request_count, allowance_units
         FROM user_ai_usage
        WHERE user_id = $1 AND usage_date >= $2::date AND usage_date < $3::date
        ORDER BY usage_date DESC, action_type`,
      [userId, fromDay, toDayExclusive],
    );
    return rows.map((r) => ({
      date: r.date,
      action: r.action_type,
      requests: r.request_count,
      allowanceUnits: r.allowance_units,
    }));
  }

  async unitsInWindows(
    userId: string,
    windows: readonly { periodStart: string; periodEnd: string }[],
  ): Promise<number[]> {
    if (windows.length === 0) return [];
    const { rows } = await this.db.query<{ units_used: number }>(
      `SELECT COALESCE(SUM(u.allowance_units), 0)::int AS units_used
         FROM unnest($2::date[], $3::date[]) WITH ORDINALITY AS w(period_start, period_end, ord)
         LEFT JOIN user_ai_usage u
           ON u.user_id = $1 AND u.usage_date >= w.period_start AND u.usage_date < w.period_end
        GROUP BY w.ord
        ORDER BY w.ord`,
      [userId, windows.map((w) => w.periodStart), windows.map((w) => w.periodEnd)],
    );
    return rows.map((r) => r.units_used);
  }

  async providerUsage(userId: string, from: Date, to: Date): Promise<ProviderUsageRow[]> {
    const { rows } = await this.db.query<{
      feature: string;
      provider_requests: number;
      failed_requests: number;
      input_tokens: string;
      output_tokens: string;
      cached_tokens: string;
      estimated_cost_usd: string;
    }>(
      `SELECT feature,
              COUNT(*)::int AS provider_requests,
              COUNT(*) FILTER (WHERE status <> 'success')::int AS failed_requests,
              COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
              COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens,
              COALESCE(SUM(cached_tokens), 0)::bigint AS cached_tokens,
              COALESCE(SUM(estimated_cost_usd), 0)::numeric(14, 6) AS estimated_cost_usd
         FROM gemini_usage_events
        WHERE user_id = $1 AND created_at >= $2 AND created_at < $3
        GROUP BY feature
        ORDER BY feature`,
      [userId, from, to],
    );
    return rows.map((r) => ({
      feature: r.feature,
      providerRequests: r.provider_requests,
      failedRequests: r.failed_requests,
      inputTokens: Number(r.input_tokens),
      outputTokens: Number(r.output_tokens),
      cachedTokens: Number(r.cached_tokens),
      estimatedCostUsd: Number(r.estimated_cost_usd),
    }));
  }

  async warnings(userId: string, periodStarts: readonly string[], planCode: string): Promise<WarningRecord[]> {
    if (periodStarts.length === 0) return [];
    const { rows } = await this.db.query<{
      period: AllowancePeriod;
      period_start: string;
      threshold: number;
      delivered_at: Date;
    }>(
      `SELECT period, period_start::text AS period_start, threshold, delivered_at
         FROM ai_allowance_warning_deliveries
        WHERE user_id = $1 AND period_start = ANY($2::date[]) AND plan_code = $3
        ORDER BY period, period_start, threshold`,
      [userId, periodStarts, planCode],
    );
    return rows.map((r) => ({
      period: r.period,
      periodStart: r.period_start,
      threshold: r.threshold,
      deliveredAt: r.delivered_at,
    }));
  }
}
