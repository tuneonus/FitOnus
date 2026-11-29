import React, { useMemo, useState } from 'react';
import { Pressable, RefreshControl, Text, View } from 'react-native';
import { Check, Crown, Leaf, Zap, type LucideIcon } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import {
  GlassButton,
  GlassCard,
  GlassHeader,
  GlassPill,
  GlassScreen,
  GlassSegmented,
} from '@/shared/components/glass';
import { PLAN_DISPLAY_ORDER, PLAN_PRESENTATION } from '../constants';
import { useMySubscription, usePlans } from '../hooks/use-subscription';
import type { BillingPeriod, PlanCode, SubscriptionPlan } from '../types/subscription';
import {
  bestYearlySaving,
  formatInr,
  formatUnits,
  monthlyEquivalentMinor,
  priceFor,
} from '../utils/subscription-format';
import { useSubscriptionStyles } from './subscription.styles';

const PLAN_ICON: Record<PlanCode, { icon: LucideIcon; color: string; tint: string }> = {
  pro: { icon: Crown, color: '#FFB21E', tint: '#4A2E12' },
  plus: { icon: Zap, color: '#FF9414', tint: '#4A2E12' },
  free: { icon: Leaf, color: '#2ED47A', tint: '#15402B' },
};

function PlanCard({
  plan,
  period,
  selected,
  current,
  onSelect,
}: {
  plan: SubscriptionPlan;
  period: BillingPeriod;
  selected: boolean;
  current: boolean;
  onSelect: () => void;
}) {
  const { s, u, g } = useSubscriptionStyles();
  const look = PLAN_ICON[plan.code];
  const Icon = look.icon;
  const presentation = PLAN_PRESENTATION[plan.code];
  const amount = priceFor(plan, period);
  const free = plan.prices.length === 0;
  const priceText = free ? formatInr(0) : amount != null ? formatInr(amount) : '—';
  const allowances = (plan.allowances ?? []).filter((a) => a.unitLimit != null);

  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      accessibilityLabel={`${plan.name}, ${priceText}${free ? '' : period === 'monthly' ? ' per month' : ' per year'}`}
      onPress={onSelect}
    >
      <GlassCard accent={selected} style={[s.planCard, selected && s.planCardSelected]}>
        <View style={s.planHead}>
          <View style={[s.tile, { backgroundColor: g.tint(look.tint) }]}>
            <Icon size={u(21)} color={g.fg(look.color)} strokeWidth={2.1} />
          </View>
          <View style={[s.flex, { gap: u(3) }]}>
            <View style={[s.row, s.gapSm, { flexWrap: 'wrap' }]}>
              <Text style={s.planTitle}>{plan.name}</Text>
              {presentation.badge ? (
                <GlassPill text={presentation.badge} tone={plan.code === 'plus' ? 'accent' : 'neutral'} />
              ) : null}
              {current ? <GlassPill text="Current plan" tone="good" /> : null}
            </View>
            <Text style={s.body}>{presentation.tagline}</Text>
          </View>
          <View style={[s.radio, selected && s.radioOn]}>{selected ? <View style={s.radioDot} /> : null}</View>
        </View>

        <View>
          <Text style={s.price}>
            {priceText}
            {!free ? <Text style={s.priceUnit}> / {period === 'monthly' ? 'month' : 'year'}</Text> : null}
          </Text>
          {!free && period === 'yearly' && amount != null ? (
            <Text style={s.caption}>≈ {formatInr(monthlyEquivalentMinor(amount))} / month, billed yearly</Text>
          ) : null}
        </View>

        <View style={{ gap: u(6) }}>
          {allowances.map((a) => (
            <View key={a.period} style={s.feature}>
              <Check size={u(14)} color={g.amberText} strokeWidth={2.4} />
              <Text style={s.featureText}>
                {formatUnits(a.unitLimit as number)} of AI per {a.period === 'weekly' ? 'week' : 'month'}
              </Text>
            </View>
          ))}
          {presentation.highlights.map((h) => (
            <View key={h} style={s.feature}>
              <Check size={u(14)} color={g.amberText} strokeWidth={2.4} />
              <Text style={s.featureText}>{h}</Text>
            </View>
          ))}
        </View>
      </GlassCard>
    </Pressable>
  );
}

export function PlansScreen() {
  const { s, u, g } = useSubscriptionStyles();
  const { goBack } = useNavigation();
  const { plans, refetch, isRefetching, currentPlanCode } = usePlans();
  const me = useMySubscription();
  const currentCode = (me.data?.available ? me.data.data.plan.code : currentPlanCode) as PlanCode | null;

  const ordered = useMemo(
    () => PLAN_DISPLAY_ORDER.map((code) => plans.find((p) => p.code === code)).filter((p): p is SubscriptionPlan => !!p),
    [plans],
  );
  const saving = bestYearlySaving(plans);

  const [period, setPeriod] = useState<BillingPeriod>('monthly');
  const [picked, setPicked] = useState<PlanCode | null>(null);
  // Default to the approved "Most Popular" plan, or the next tier up from the member's current plan.
  const selected: PlanCode = picked ?? (currentCode === 'plus' || currentCode === 'pro' ? 'pro' : 'plus');
  const selectedPlan = ordered.find((p) => p.code === selected);

  const isCurrent = currentCode != null && selected === currentCode;
  const isFree = selectedPlan?.prices.length === 0;
  const ctaTitle = isCurrent
    ? 'Your current plan'
    : isFree
      ? 'Free is always included'
      : `Request ${selectedPlan?.name ?? ''} Access`;

  return (
    <GlassScreen
      tabRoot={false}
      header={<GlassHeader onBack={goBack} title="Choose Your Plan" subtitle="Unlock the full power of FitOnus AI" />}
      refreshControl={
        <RefreshControl
          refreshing={isRefetching}
          onRefresh={() => {
            void refetch();
            void me.refetch();
          }}
          tintColor={g.orange}
          colors={[g.orange]}
        />
      }
      footer={
        <View>
          {/* Disabled until the access-request endpoint exists (SUBSCRIPTION_ENDPOINTS.accessRequests). */}
          <GlassButton
            title={ctaTitle}
            disabled
            accessibilityLabel={isCurrent || isFree ? ctaTitle : `${ctaTitle}. Not available yet`}
          />
          <Text style={s.footerNote}>
            {isCurrent || isFree
              ? 'Plans are granted by the FitOnus team for now.'
              : 'Access requests aren’t available yet. Plans are granted by the FitOnus team for now.'}
          </Text>
        </View>
      }
    >
      <GlassSegmented
        label="Billing period"
        options={[
          ['monthly', 'Monthly'],
          ['yearly', saving ? `Yearly · Save ${saving}%` : 'Yearly'],
        ]}
        value={period}
        onChange={setPeriod}
      />
      <View accessibilityRole="radiogroup" style={{ gap: u(12) }}>
        {ordered.map((plan) => (
          <PlanCard
            key={plan.code}
            plan={plan}
            period={period}
            selected={plan.code === selected}
            current={plan.code === currentCode}
            onSelect={() => setPicked(plan.code)}
          />
        ))}
      </View>
    </GlassScreen>
  );
}
