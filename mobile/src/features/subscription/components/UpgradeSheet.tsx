import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { Crown, Zap } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { BottomSheet } from '@/shared/components/ui/BottomSheet';
import { GlassButton, GlassPill, GlassSegmented } from '@/shared/components/glass';
import { PLAN_PRESENTATION } from '../constants';
import { usePlans } from '../hooks/use-subscription';
import type { AllowanceWindow, BillingPeriod, PlanCode } from '../types/subscription';
import { formatCountdown, formatInr, priceFor, usagePercent } from '../utils/subscription-format';
import { useSubscriptionStyles } from '../screens/subscription.styles';

const UPGRADE_TIERS: { code: PlanCode; icon: typeof Crown; color: string }[] = [
  { code: 'plus', icon: Zap, color: '#FF9414' },
  { code: 'pro', icon: Crown, color: '#FFB21E' },
];

/**
 * Upgrade prompt: a compact Plus vs Pro comparison that leads to Choose Your Plan. Opened from usage warnings;
 * purchasing is not available, so it only navigates.
 */
export function UpgradeSheet({
  open,
  onClose,
  window,
  currentPlan,
  now,
}: {
  open: boolean;
  onClose: () => void;
  /** The allowance window that prompted the upgrade, if any. */
  window?: AllowanceWindow | null | undefined;
  currentPlan?: PlanCode | null | undefined;
  now?: number | undefined;
}) {
  const { s, u, g } = useSubscriptionStyles();
  const { navigate } = useNavigation();
  const { plans } = usePlans();
  const [period, setPeriod] = useState<BillingPeriod>('monthly');
  const pct = window ? usagePercent(window) : null;
  const countdown = window ? formatCountdown(window.resetsAt, now) : null;
  const tiers = UPGRADE_TIERS.filter((t) => {
    const rank = plans.find((p) => p.code === t.code)?.tierRank ?? 0;
    const currentRank = plans.find((p) => p.code === currentPlan)?.tierRank ?? -1;
    return rank > currentRank;
  });

  const description =
    window && pct != null
      ? `You've used ${pct}% of your ${window.period} AI allowance${countdown ? `. It resets in ${countdown}.` : '.'}`
      : 'A bigger plan gives you a larger weekly and monthly AI allowance.';

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="Get more AI with FitOnus"
      description={description}
      footer={
        <View style={{ gap: u(8) }}>
          <GlassButton
            title="See Plans"
            icon={Crown}
            onPress={() => {
              onClose();
              navigate('plans');
            }}
          />
          <GlassButton title="Not now" variant="ghost" onPress={onClose} />
        </View>
      }
    >
      <View style={{ gap: u(12) }}>
        <GlassSegmented
          label="Billing period"
          options={[
            ['monthly', 'Monthly'],
            ['yearly', 'Yearly'],
          ]}
          value={period}
          onChange={setPeriod}
        />
        {tiers.map(({ code, icon: Icon, color }) => {
          const plan = plans.find((p) => p.code === code);
          if (!plan) return null;
          const amount = priceFor(plan, period);
          const look = PLAN_PRESENTATION[code];
          return (
            <View key={code} style={[s.row, s.gapMd]}>
              <View style={s.tile}>
                <Icon size={u(20)} color={g.fg(color)} strokeWidth={2.1} />
              </View>
              <View style={s.flex}>
                <View style={[s.row, s.gapSm]}>
                  <Text style={s.planTitle}>{plan.name}</Text>
                  {look.badge ? <GlassPill text={look.badge} tone={code === 'plus' ? 'accent' : 'neutral'} /> : null}
                </View>
                <Text style={s.caption}>{look.tagline}</Text>
              </View>
              <Text style={s.statSmall}>
                {amount != null ? formatInr(amount) : '—'}
                <Text style={s.statUnit}> /{period === 'monthly' ? 'mo' : 'yr'}</Text>
              </Text>
            </View>
          );
        })}
        {tiers.length === 0 ? <Text style={s.body}>You’re already on the top plan.</Text> : null}
      </View>
    </BottomSheet>
  );
}
