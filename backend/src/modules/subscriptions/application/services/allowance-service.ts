import {
  resolveAllowanceWindows,
  utcPeriodBounds,
  type AllowanceAdjustment,
  type AllowancePeriod,
  type AllowancePolicy,
  type AllowanceWindow,
} from '../../domain/allowance.js';
import type { SubscriptionEntitlementService } from '../use-cases/read-subscriptions.js';

export type AiAllowanceAction = 'coach_chat' | 'meal_photo' | 'voice_meal' | 'workout_generator';

/**
 * Approved weights (Monetization M01), used only if a feature has no active row in ai_feature_unit_weights (the
 * migration seeds one per feature). Charging these keeps a missing row from making a feature free.
 */
export const FALLBACK_UNIT_WEIGHTS: Readonly<Record<AiAllowanceAction, number>> = {
  coach_chat: 1,
  voice_meal: 2,
  meal_photo: 3,
  workout_generator: 5,
};

export interface AllowanceThresholdCrossing {
  period: AllowancePeriod;
  periodStart: string;
  threshold: number;
}

export interface AllowanceRepository {
  listActivePolicies(planCode: string): Promise<AllowancePolicy[]>;
  /** Non-revoked adjustments of the member that may affect the given windows (ending after `from`). */
  listAdjustments(userId: string, from: Date): Promise<AllowanceAdjustment[]>;
  activeUnitWeight(action: AiAllowanceAction): Promise<number | null>;
  /** Inserts crossings for the plan, ignoring ones already recorded; returns those this call recorded. */
  recordThresholdCrossings(
    userId: string,
    crossings: readonly AllowanceThresholdCrossing[],
    planCode: string,
  ): Promise<AllowanceThresholdCrossing[]>;
}

export interface AllowanceQuote {
  planCode: string;
  unitWeight: number;
  windows: AllowanceWindow[];
}

/**
 * The AI quota's view of subscription allowances (it implements the quota's AiAllowanceProvider port). The plan
 * comes from the M02 entitlement service, so expiry, revocation and provider status apply exactly as everywhere
 * else.
 */
export class SubscriptionAllowanceService {
  constructor(
    private readonly entitlements: SubscriptionEntitlementService,
    private readonly repo: AllowanceRepository,
  ) {}

  async quote(userId: string, action: AiAllowanceAction, now: Date): Promise<AllowanceQuote> {
    // The earliest window start bounds which adjustments can matter (a monthly window can start before the week's).
    const from = new Date(
      Math.min(utcPeriodBounds('weekly', now).start.getTime(), utcPeriodBounds('monthly', now).start.getTime()),
    );
    const [entitlement, weight, adjustments] = await Promise.all([
      this.entitlements.resolve(userId, now),
      this.repo.activeUnitWeight(action),
      this.repo.listAdjustments(userId, from),
    ]);
    const policies = await this.repo.listActivePolicies(entitlement.plan.code);
    return {
      planCode: entitlement.plan.code,
      unitWeight: weight ?? FALLBACK_UNIT_WEIGHTS[action],
      windows: resolveAllowanceWindows({ policies, adjustments, now }),
    };
  }

  recordThresholdCrossings(
    userId: string,
    crossings: readonly AllowanceThresholdCrossing[],
    planCode: string,
  ): Promise<AllowanceThresholdCrossing[]> {
    return this.repo.recordThresholdCrossings(userId, crossings, planCode);
  }
}
