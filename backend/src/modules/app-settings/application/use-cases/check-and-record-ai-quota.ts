import { AppError } from '../../../../shared/errors/app-error.js';
import type {
  AiLimitsSettingValue,
  AiUsageActionType,
  FeatureFlagsSettingValue,
} from '../../domain/app-setting.js';
import type {
  AiAllowanceProvider,
  AiAllowanceQuote,
  AiAllowanceThresholdCrossing,
  AiAllowanceWindowUsage,
  AppSettingsRepository,
} from '../ports.js';

export interface CheckAiQuotaInput {
  userId: string;
  actionType: AiUsageActionType;
}

export interface CheckAiQuotaResult {
  userId: string;
  actionType: AiUsageActionType;
  /** UTC day the unit was charged to; pass it back to `release` so a refund hits the same day. */
  usageDate: string;
  /** Units used for this action today, including the one just reserved. */
  currentUsage: number;
  limit: number;
  remaining: number;
  /** Units used across all AI actions today, including the one just reserved. */
  totalUsage: number;
  totalLimit: number;
  /** Subscription allowance units charged with this request (0 when no allowance applies). */
  unitsCharged: number;
  /** Post-charge usage of each enforced allowance window (empty when the plan has no allowance policy). */
  allowanceWindows: AiAllowanceWindowUsage[];
  /** The member's plan and the warning thresholds per window, for recording warnings after the request. */
  allowance: AiAllowanceQuote | null;
}

/** Applied when a setting row is missing, so a missing row can never mean "unlimited". */
export const DEFAULT_FEATURE_FLAGS: FeatureFlagsSettingValue = {
  aiCoach: true,
  mealPhotoScanner: true,
  voiceMealEntry: true,
  workoutGenerator: true,
};

export const DEFAULT_AI_LIMITS: AiLimitsSettingValue = {
  dailyGlobalLimit: 50,
  coachChatDailyLimit: 20,
  mealPhotoDailyLimit: 10,
  voiceMealDailyLimit: 10,
  workoutGeneratorDailyLimit: 10,
};

const FLAG_BY_ACTION: Readonly<Record<AiUsageActionType, keyof FeatureFlagsSettingValue>> = {
  coach_chat: 'aiCoach',
  meal_photo: 'mealPhotoScanner',
  voice_meal: 'voiceMealEntry',
  workout_generator: 'workoutGenerator',
};

const LIMIT_BY_ACTION: Readonly<Record<AiUsageActionType, keyof AiLimitsSettingValue>> = {
  coach_chat: 'coachChatDailyLimit',
  meal_photo: 'mealPhotoDailyLimit',
  voice_meal: 'voiceMealDailyLimit',
  workout_generator: 'workoutGeneratorDailyLimit',
};

const DISABLED_MESSAGE: Readonly<Record<AiUsageActionType, string>> = {
  coach_chat: 'The AI Coach is currently disabled by system administrators.',
  meal_photo: 'AI Meal Photo Scanner is currently disabled by system administrators.',
  voice_meal: 'Voice Meal Entry is currently disabled by system administrators.',
  workout_generator: 'AI Workout Generator is currently disabled by system administrators.',
};

const DAY_MS = 86_400_000;

/** The UTC calendar day of an instant (YYYY-MM-DD). */
export const utcDay = (instant: Date): string => instant.toISOString().slice(0, 10);

/** A stored limit that is not a non-negative integer falls back to the default, never to "unlimited". */
const limitOrDefault = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback;

/**
 * Feature-flag and daily-quota policy for AI operations.
 *
 * - Settings are read from PostgreSQL on every call, so an administrator's change applies to the
 *   very next request (no process-local cache to go stale).
 * - `dailyGlobalLimit` is the cap on the TOTAL AI operations one user may perform per UTC day across
 *   all AI features ("Max total AI ops / user / day" in the admin panel). It is not a platform-wide cap.
 * - The limit check and the increment are one atomic repository operation (`reserveAiUsage`).
 * - Usage days are UTC days.
 * - When an allowance provider is wired, the member's subscription allowance (weekly and/or monthly windows of
 *   weighted units) is enforced in the same atomic reservation, after the daily limits. Exhaustion is reported as
 *   AI_ALLOWANCE_EXCEEDED, distinct from the daily AI_QUOTA_EXCEEDED.
 */
export class CheckAndRecordAiQuotaUseCase {
  constructor(
    private readonly repo: AppSettingsRepository,
    private readonly allowance?: AiAllowanceProvider,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** Throws FEATURE_DISABLED when the feature is switched off. Reads settings only; charges nothing. */
  async assertEnabled(actionType: AiUsageActionType): Promise<void> {
    const setting = await this.repo.getSettingByKey('features.flags');
    this.assertFlagEnabled(setting?.value, actionType);
  }

  /** Enforces the feature flag, then atomically reserves one unit against both daily limits. */
  async execute(input: CheckAiQuotaInput): Promise<CheckAiQuotaResult> {
    const { userId, actionType } = input;
    const [featuresSetting, limitsSetting] = await Promise.all([
      this.repo.getSettingByKey('features.flags'),
      this.repo.getSettingByKey('ai.limits'),
    ]);

    this.assertFlagEnabled(featuresSetting?.value, actionType);

    const limits: AiLimitsSettingValue = { ...DEFAULT_AI_LIMITS, ...limitsSetting?.value };
    const actionLimit = limitOrDefault(
      limits[LIMIT_BY_ACTION[actionType]],
      DEFAULT_AI_LIMITS[LIMIT_BY_ACTION[actionType]],
    );
    const totalLimit = limitOrDefault(limits.dailyGlobalLimit, DEFAULT_AI_LIMITS.dailyGlobalLimit);

    const now = this.clock();
    const quote = this.allowance ? await this.allowance.quote(userId, actionType, now) : null;
    const reserved = await this.repo.reserveAiUsage({
      userId,
      actionType,
      actionLimit,
      totalLimit,
      usageDate: utcDay(now),
      ...(quote && quote.windows.length > 0
        ? {
            allowance: {
              units: quote.unitWeight,
              windows: quote.windows.map(({ period, periodStart, periodEnd, unitLimit }) => ({
                period,
                periodStart,
                periodEnd,
                unitLimit,
              })),
            },
          }
        : {}),
    });

    if (!reserved.allowed) {
      if (reserved.reason === 'allowance_limit') {
        const { window } = reserved;
        const resetsAt = `${window.periodEnd}T00:00:00.000Z`;
        throw new AppError(
          'rate_limited',
          'AI_ALLOWANCE_EXCEEDED',
          `Your ${window.period} AI allowance (${window.unitLimit} units) has been used. It resets at ${resetsAt}.`,
          {
            scope: 'allowance',
            period: window.period,
            planCode: quote?.planCode ?? null,
            action: actionType,
            unitLimit: window.unitLimit,
            unitsUsed: window.unitsUsed,
            unitsRequired: quote?.unitWeight ?? 0,
            periodStart: window.periodStart,
            resetsAt,
          },
        );
      }
      const resetsAt = new Date(Date.parse(`${reserved.usageDate}T00:00:00Z`) + DAY_MS).toISOString();
      if (reserved.reason === 'action_limit') {
        throw new AppError(
          'rate_limited',
          'AI_QUOTA_EXCEEDED',
          `Daily limit for this AI feature (${actionLimit} requests) has been reached. Quota resets at 00:00 UTC.`,
          { scope: 'feature', action: actionType, limit: actionLimit, used: reserved.actionCount, resetsAt },
        );
      }
      throw new AppError(
        'rate_limited',
        'AI_QUOTA_EXCEEDED',
        `Daily limit for AI usage (${totalLimit} requests across all AI features) has been reached. Quota resets at 00:00 UTC.`,
        { scope: 'total', action: actionType, limit: totalLimit, used: reserved.totalCount, resetsAt },
      );
    }

    return {
      userId,
      actionType,
      usageDate: reserved.usageDate,
      currentUsage: reserved.actionCount,
      limit: actionLimit,
      remaining: Math.max(0, actionLimit - reserved.actionCount),
      totalUsage: reserved.totalCount,
      totalLimit,
      unitsCharged: reserved.unitsCharged ?? 0,
      allowanceWindows: reserved.allowanceWindows ?? [],
      allowance: quote,
    };
  }

  /** Refunds a reservation (used only when the request failed before reaching the provider). */
  async release(
    reservation: Pick<CheckAiQuotaResult, 'userId' | 'actionType' | 'usageDate'> & { unitsCharged?: number },
  ): Promise<void> {
    await this.repo.releaseAiUsage({
      userId: reservation.userId,
      actionType: reservation.actionType,
      usageDate: reservation.usageDate,
      ...(reservation.unitsCharged ? { units: reservation.unitsCharged } : {}),
    });
  }

  /** Gives back the allowance units of a response served from the semantic cache; the request stays charged. */
  async refundAllowance(reservation: CheckAiQuotaResult): Promise<void> {
    if (reservation.unitsCharged <= 0) return;
    await this.repo.refundAllowanceUnits({
      userId: reservation.userId,
      actionType: reservation.actionType,
      usageDate: reservation.usageDate,
      units: reservation.unitsCharged,
    });
  }

  /**
   * Records every warning threshold (e.g. 80/90/100%) the member's usage has reached in each allowance window,
   * once per member, plan, period and threshold. `unitsRefunded` is what was given back after the charge (a cache hit).
   * Returns the crossings recorded by this call. Delivery (push/in-app) is a later phase.
   */
  async recordAllowanceWarnings(
    reservation: CheckAiQuotaResult,
    unitsRefunded = 0,
  ): Promise<AiAllowanceThresholdCrossing[]> {
    if (!this.allowance || !reservation.allowance) return [];
    const crossings = allowanceThresholdCrossings(reservation, unitsRefunded);
    if (crossings.length === 0) return [];
    return this.allowance.recordThresholdCrossings(reservation.userId, crossings, reservation.allowance.planCode);
  }

  private assertFlagEnabled(
    stored: FeatureFlagsSettingValue | undefined,
    actionType: AiUsageActionType,
  ): void {
    const flags: FeatureFlagsSettingValue = { ...DEFAULT_FEATURE_FLAGS, ...stored };
    // Only an explicit `true` enables a feature: a corrupt stored value fails closed.
    if (flags[FLAG_BY_ACTION[actionType]] !== true) {
      throw new AppError('unprocessable', 'FEATURE_DISABLED', DISABLED_MESSAGE[actionType], {
        action: actionType,
      });
    }
  }
}

/** The thresholds each window's final usage has reached (usage / limit, in percent). */
export function allowanceThresholdCrossings(
  reservation: CheckAiQuotaResult,
  unitsRefunded = 0,
): AiAllowanceThresholdCrossing[] {
  const crossings: AiAllowanceThresholdCrossing[] = [];
  for (const usage of reservation.allowanceWindows) {
    const used = Math.max(0, usage.unitsUsed - unitsRefunded);
    if (usage.unitLimit <= 0 || used <= 0) continue;
    const quoted = reservation.allowance?.windows.find(
      (w) => w.period === usage.period && w.periodStart === usage.periodStart,
    );
    for (const threshold of quoted?.warningThresholds ?? []) {
      if (used * 100 >= threshold * usage.unitLimit) {
        crossings.push({ period: usage.period, periodStart: usage.periodStart, threshold });
      }
    }
  }
  return crossings;
}
