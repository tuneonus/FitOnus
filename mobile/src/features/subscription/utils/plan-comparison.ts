import type { SubscriptionPlan } from '../types/subscription';

/** Compare only configured, enforced allowances. No amounts or multipliers come from the offline price catalogue. */
export function planUsageHighlights(plan: SubscriptionPlan, plans: SubscriptionPlan[]): string[] {
  if (plan.code === 'free') return ['Standard AI usage'];
  const free = plans.find((p) => p.code === 'free');
  return (['daily', 'weekly'] as const).flatMap((period) => {
    const base = free?.allowances?.find((a) => a.period === period)?.unitLimit;
    const limit = plan.allowances?.find((a) => a.period === period)?.unitLimit;
    if (base == null || limit == null || !Number.isSafeInteger(base) || !Number.isSafeInteger(limit) || base <= 0 || limit < 0) return [];
    const ratio = limit / base;
    // Mark rounded ratios as approximate so arbitrary admin values never imply an exact entitlement.
    const rounded = Number(ratio.toFixed(2));
    const prefix = Math.abs(rounded - ratio) > Number.EPSILON ? '≈ ' : '';
    return [`${prefix}${rounded}× ${period} AI usage compared with Free`];
  });
}
