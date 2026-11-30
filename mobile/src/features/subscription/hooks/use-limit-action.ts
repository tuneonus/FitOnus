import { useCallback } from 'react';
import type { AllowancePeriod } from '../types/subscription';
import { limitAction, type LimitAction } from '../utils/limit-notice';
import { hasEnded } from '../utils/subscription-format';
import { useNow } from './use-now';
import { useMySubscription, usePlans } from './use-subscription';

/** The member's prompt for a limit: Renew after their subscription ended, Upgrade only when a higher plan lifts it. */
export function useLimitAction(): {
  actionFor: (period: AllowancePeriod | null, unitLimit: number | null) => LimitAction;
  ended: boolean;
} {
  const me = useMySubscription();
  const { plans, currentPlanCode } = usePlans();
  const now = useNow();
  const data = me.data?.available ? me.data.data : null;
  const ended = data?.subscription ? hasEnded(data.subscription, now) : false;
  const currentTierRank = data?.plan.tierRank ?? plans.find((p) => p.code === currentPlanCode)?.tierRank ?? 0;
  const actionFor = useCallback(
    (period: AllowancePeriod | null, unitLimit: number | null) =>
      limitAction({ ended, plans, currentTierRank, period, unitLimit }),
    [ended, plans, currentTierRank],
  );
  return { actionFor, ended };
}
