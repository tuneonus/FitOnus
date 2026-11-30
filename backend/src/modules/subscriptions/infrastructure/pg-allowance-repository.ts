import type { SqlExecutor } from '../../../database/transaction.js';
import type {
  AiAllowanceAction,
  AllowanceRepository,
  AllowanceThresholdCrossing,
} from '../application/services/allowance-service.js';
import type { AllowanceAdjustment, AllowancePeriod, AllowancePolicy } from '../domain/allowance.js';

export class PgAllowanceRepository implements AllowanceRepository {
  constructor(private readonly db: SqlExecutor) {}

  async listActivePolicies(planCode: string): Promise<AllowancePolicy[]> {
    const { rows } = await this.db.query<{
      plan_code: string;
      period: AllowancePeriod;
      unit_limit: number;
      warning_thresholds: number[];
      is_enforced: boolean;
    }>(
      `SELECT plan_code, period, unit_limit, warning_thresholds, is_enforced
         FROM ai_allowance_policies
        WHERE plan_code = $1 AND is_active`,
      [planCode],
    );
    return rows.map((r) => ({
      planCode: r.plan_code,
      period: r.period,
      unitLimit: r.unit_limit,
      warningThresholds: [...r.warning_thresholds].sort((a, b) => a - b),
      isEnforced: r.is_enforced,
    }));
  }

  async listAdjustments(userId: string, from: Date): Promise<AllowanceAdjustment[]> {
    const { rows } = await this.db.query<{
      id: string;
      adjustment_type: AllowanceAdjustment['adjustmentType'];
      period: AllowancePeriod;
      unit_amount: number;
      starts_at: Date;
      ends_at: Date | null;
      created_at: Date;
    }>(
      `SELECT id, adjustment_type, period, unit_amount, starts_at, ends_at, created_at
         FROM user_ai_allowance_adjustments
        WHERE user_id = $1 AND revoked_at IS NULL AND (ends_at IS NULL OR ends_at > $2)`,
      [userId, from],
    );
    return rows.map((r) => ({
      id: r.id,
      adjustmentType: r.adjustment_type,
      period: r.period,
      unitAmount: r.unit_amount,
      startsAt: r.starts_at,
      endsAt: r.ends_at,
      createdAt: r.created_at,
    }));
  }

  async activeUnitWeight(action: AiAllowanceAction): Promise<number | null> {
    const { rows } = await this.db.query<{ units: number }>(
      `SELECT units FROM ai_feature_unit_weights WHERE action_type = $1 AND is_active`,
      [action],
    );
    return rows[0]?.units ?? null;
  }

  async recordThresholdCrossings(
    userId: string,
    crossings: readonly AllowanceThresholdCrossing[],
    planCode: string,
  ): Promise<AllowanceThresholdCrossing[]> {
    if (crossings.length === 0) return [];
    const { rows } = await this.db.query<{
      period: AllowancePeriod;
      period_start: string;
      threshold: number;
    }>(
      `INSERT INTO ai_allowance_warning_deliveries (user_id, period, period_start, plan_code, threshold)
       SELECT $1, c.period, c.period_start, $5, c.threshold
         FROM unnest($2::text[], $3::date[], $4::smallint[]) AS c(period, period_start, threshold)
       ON CONFLICT (user_id, period, period_start, plan_code, threshold) DO NOTHING
       RETURNING period, period_start::text AS period_start, threshold`,
      [
        userId,
        crossings.map((c) => c.period),
        crossings.map((c) => c.periodStart),
        crossings.map((c) => c.threshold),
        planCode,
      ],
    );
    return rows.map((r) => ({ period: r.period, periodStart: r.period_start, threshold: r.threshold }));
  }
}
