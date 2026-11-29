import React from 'react';
import { Text, View } from 'react-native';
import { AlertTriangle, Clock, Crown, Gauge, Lock } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { GlassButton, GlassCard, GlassGradient, GlassList, GlassPill, GlassSkeleton } from '@/shared/components/glass';
import { useAiUsage, useMySubscription } from '../hooks/use-subscription';
import { useNow } from '../hooks/use-now';
import { usageColor, useSubscriptionStyles } from '../screens/subscription.styles';
import {
  bindingWindow,
  formatResetDate,
  formatUnits,
  hasEnded,
  periodLabel,
  periodNoun,
  remainingUnits,
  subscriptionStatus,
  usagePercent,
  warningLevel,
} from '../utils/subscription-format';
import { UsageBar } from './UsageBar';

/**
 * Profile plan section: the plan card (current plan, the allowance window closest to its limit, upgrade entry
 * point) and the Subscription & Billing row.
 */
export function SubscriptionCard() {
  const { s, u, g } = useSubscriptionStyles();
  const { navigate } = useNavigation();
  const me = useMySubscription();
  const usage = useAiUsage();
  const now = useNow();

  const row = (
    <GlassList
      rows={[
        {
          key: 'subscription',
          icon: Crown,
          color: g.amber,
          tint: '#4A2E12',
          title: 'Subscription & Billing',
          subtitle: 'Plan details, complimentary access and billing history',
          onPress: () => navigate('subscription'),
        },
      ]}
    />
  );

  if (me.isPending && usage.isPending) {
    return (
      <>
        <GlassSkeleton height={u(170)} />
        {row}
      </>
    );
  }

  const plan = me.data?.available ? me.data.data.plan : null;
  const sub = me.data?.available ? me.data.data.subscription : null;
  const ended = sub ? hasEnded(sub, now) : false;
  const status = sub ? subscriptionStatus(sub, now) : null;
  const windows = usage.data?.available ? usage.data.data.windows : [];
  const w = bindingWindow(windows);
  const pct = w ? usagePercent(w) : null;
  const level = warningLevel(pct);
  const color = usageColor(g, level);
  const isTopTier = plan?.code === 'pro' && !ended;
  const hasLimit = !!w && w.unitLimit != null && pct != null;

  let usageNote: string;
  if (!usage.data?.available) usageNote = 'AI usage tracking isn’t available yet.';
  else if (!w) usageNote = 'No AI allowance applies to your plan yet.';
  else usageNote = 'Your AI allowance hasn’t been set yet.';

  const onCardPress = () => {
    if (ended) navigate('subscriptionExpired');
    else if (level === 100) navigate('aiLimitReached');
    else navigate('aiUsage');
  };

  return (
    <>
      <GlassCard accent onPress={onCardPress} accessibilityLabel="Your plan and AI usage">
        <GlassGradient
          direction="diagonal"
          stops={[
            [0, g.tint('#5A3412'), 1],
            [0.4, g.card, 1],
            [1, g.tint('#4A2E12'), 1],
          ]}
        />
        <View style={[s.row, s.gapMd]}>
          <View style={s.tile}>
            <Crown size={u(22)} color={g.amber} strokeWidth={2.1} />
          </View>
          <View style={s.flex}>
            <View style={[s.row, s.gapSm, { flexWrap: 'wrap' }]}>
              <Text style={s.planName} numberOfLines={1}>
                {plan ? `${plan.name} Plan` : 'Your Plan'}
              </Text>
              {status && status.label !== 'Active' ? <GlassPill text={status.label} tone={status.tone} /> : null}
            </View>
            <Text style={s.caption} numberOfLines={1}>
              {hasLimit ? `AI Access (${periodLabel(w.period)})` : (status?.detail ?? 'Plans and AI allowance')}
            </Text>
          </View>
          {hasLimit ? (
            <View accessible accessibilityLabel={`${w.unitsUsed} of ${w.unitLimit} units used`}>
              <Text style={s.usageValue}>
                {w.unitsUsed} / {w.unitLimit}
              </Text>
              <Text style={s.usageUnit}>units</Text>
            </View>
          ) : null}
        </View>

        {hasLimit ? <UsageBar percent={pct} color={color} /> : <Text style={[s.body, { marginTop: u(10) }]}>{usageNote}</Text>}

        {level ? (
          <View style={[s.metaItem, { marginTop: u(10) }]} accessibilityLiveRegion="polite">
            <AlertTriangle size={u(13)} color={color} strokeWidth={2.2} />
            <Text style={[s.metaText, { color, fontWeight: '600' }]}>
              {level === 100
                ? `AI limit reached · resets ${formatResetDate(w!.resetsAt)}`
                : level === 90
                  ? `Only ${formatUnits(remainingUnits(w!) ?? 0)} left this ${periodNoun(w!.period)}`
                  : `${pct}% of your ${w!.period} allowance used`}
            </Text>
          </View>
        ) : null}

        {hasLimit || plan?.code === 'free' ? (
          <View style={s.meta}>
            {hasLimit ? (
              <View style={s.metaItem}>
                <Clock size={u(13)} color={g.muted} strokeWidth={2} />
                <Text style={s.metaText}>Resets on {formatResetDate(w.resetsAt)}</Text>
              </View>
            ) : null}
            {plan?.code === 'free' ? (
              <View style={s.metaItem}>
                <Lock size={u(13)} color={g.muted} strokeWidth={2} />
                <Text style={s.metaText}>Limited AI access</Text>
              </View>
            ) : status && hasLimit ? (
              <View style={s.metaItem}>
                <Gauge size={u(13)} color={g.muted} strokeWidth={2} />
                <Text style={s.metaText}>{status.detail}</Text>
              </View>
            ) : null}
          </View>
        ) : null}

        <GlassButton
          title={isTopTier ? 'View AI Usage' : ended ? 'Renew Plan' : 'Upgrade Plan'}
          icon={isTopTier ? Gauge : Crown}
          variant={isTopTier ? 'outline' : 'primary'}
          onPress={() => navigate(isTopTier ? 'aiUsage' : 'plans')}
          style={s.cta}
        />
      </GlassCard>
      {row}
    </>
  );
}
