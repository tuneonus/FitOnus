import type { SubscriptionPlan } from '../types/subscription';

/** The plan one tier below, which a paid plan's AI usage is compared with (Plus → Free, Pro → Plus). */
function tierBelow(plan: SubscriptionPlan, plans: SubscriptionPlan[]): SubscriptionPlan | null {
  return plans
    .filter((p) => p.tierRank < plan.tierRank)
    .reduce<SubscriptionPlan | null>((best, p) => (best == null || p.tierRank > best.tierRank ? p : best), null);
}

function ratioLabel(ratio: number): string {
  // Mark rounded ratios as approximate so arbitrary admin values never imply an exact entitlement.
  const rounded = Number(ratio.toFixed(2));
  return `${Math.abs(rounded - ratio) > Number.EPSILON ? '≈ ' : ''}${rounded}×`;
}

/**
 * The AI usage multiplier against the tier below, from configured, enforced allowances only ("2× Plus AI usage").
 * Admin changes to either plan change the multiplier. No amounts or multipliers come from the offline price
 * catalogue, and a missing, disabled or zero baseline produces no line.
 */
export function planUsageHighlights(plan: SubscriptionPlan, plans: SubscriptionPlan[]): string[] {
  const base = tierBelow(plan, plans);
  if (!base) return [];
  const ratios = (['daily', 'weekly'] as const).flatMap((period) => {
    const baseLimit = base.allowances?.find((a) => a.period === period)?.unitLimit;
    const limit = plan.allowances?.find((a) => a.period === period)?.unitLimit;
    if (baseLimit == null || limit == null || !Number.isSafeInteger(baseLimit) || !Number.isSafeInteger(limit)) return [];
    if (baseLimit <= 0 || limit < 0) return [];
    return [{ period, label: ratioLabel(limit / baseLimit) }];
  });
  if (ratios.length === 2 && ratios[0]!.label === ratios[1]!.label) {
    return [`${ratios[0]!.label} ${base.name} AI usage, daily and weekly`];
  }
  return ratios.map((r) => `${r.label} ${base.name} ${r.period} AI usage`);
}
