import React from 'react';
import { Text, View } from 'react-native';
import { CreditCard, Crown, Gauge } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { GlassButton, GlassCard, GlassList, GlassPill, GlassSkeleton } from '@/shared/components/glass';
import { useLimitAction } from '../hooks/use-limit-action';
import { useAiUsage, useMySubscription } from '../hooks/use-subscription';
import { useNow } from '../hooks/use-now';
import { useSubscriptionStyles } from '../screens/subscription.styles';
import {
  bindingWindow,
  formatResetWhen,
  periodLabel,
  subscriptionStatus,
  usagePercent,
} from '../utils/subscription-format';
import { UsageWarningBanner } from './UsageWarningBanner';

/**
 * Profile plan section, kept compact: a usage warning only at 80% or more, one plan row with an Upgrade (or Renew)
 * button, then Usage and Billing rows. Details live on the AI Usage and Subscription screens.
 */
export function SubscriptionCard() {
  const { s, u, g } = useSubscriptionStyles();
  const { navigate } = useNavigation();
  const me = useMySubscription();
  const usage = useAiUsage();
  const now = useNow();

  const plan = me.data?.available ? me.data.data.plan : null;
  const sub = me.data?.available ? me.data.data.subscription : null;
  const status = sub ? subscriptionStatus(sub, now) : null;
  const { actionFor } = useLimitAction();
  const windows = usage.data?.available ? usage.data.data.windows : [];
  const w = bindingWindow(windows);
  const pct = w ? usagePercent(w) : null;
  const toPlans = () => navigate('plans');
  const toRenew = () => navigate('subscriptionExpired');
  // The plan row offers Renew after an ended subscription, else Upgrade while a higher plan exists; the warning
  // offers Upgrade only when a higher plan lifts that window's limit.
  const planAction = actionFor(null, null);
  const warnAction = w ? actionFor(w.period, w.unitLimit) : null;

  let caption: string;
  if (status && status.label !== 'Active') caption = status.detail;
  else if (plan?.code === 'free' || !plan) caption = 'Limited AI access';
  else caption = status?.detail ?? 'Larger AI allowance';

  let usageSubtitle: string;
  if (usage.isPending) usageSubtitle = 'Loading…';
  else if (!usage.data?.available) usageSubtitle = 'Usage tracking isn’t available yet';
  else if (!w || pct == null) usageSubtitle = 'No AI limit set for your plan yet';
  else usageSubtitle = `${periodLabel(w.period)} limit ${pct}% used · resets ${formatResetWhen(w.resetsAt, now)}`;

  return (
    <>
      {w ? (
        <UsageWarningBanner
          window={w}
          now={now}
          onUpgrade={warnAction === 'renew' ? toRenew : warnAction === 'upgrade' ? toPlans : undefined}
          upgradeLabel={warnAction === 'renew' ? 'Renew' : 'Upgrade'}
          onLimitDetails={() => navigate('aiLimitReached')}
        />
      ) : null}

      <GlassCard accessibilityLabel="Your plan">
        {me.isPending ? (
          <GlassSkeleton height={34} />
        ) : (
          <View style={s.planRow}>
            <View style={s.planRowTile}>
              <Crown size={u(17)} color={g.amber} strokeWidth={2.1} />
            </View>
            <View style={s.flex}>
              <View style={[s.row, s.gapSm, { flexWrap: 'wrap' }]}>
                <Text style={s.planRowName} numberOfLines={1}>
                  {plan ? `${plan.name} plan` : 'Your plan'}
                </Text>
                {status && status.label !== 'Active' ? <GlassPill text={status.label} tone={status.tone} /> : null}
              </View>
              <Text style={s.caption} numberOfLines={1}>
                {caption}
              </Text>
            </View>
            {planAction ? (
              <GlassButton
                title={planAction === 'renew' ? 'Renew' : 'Upgrade'}
                size="small"
                onPress={planAction === 'renew' ? toRenew : toPlans}
              />
            ) : null}
          </View>
        )}
      </GlassCard>

      <GlassList
        rows={[
          {
            key: 'usage',
            icon: Gauge,
            color: g.amber,
            tint: '#4A2E12',
            title: 'Usage',
            subtitle: usageSubtitle,
            onPress: () => navigate('aiUsage'),
          },
          {
            key: 'billing',
            icon: CreditCard,
            color: '#7FB8FF',
            tint: '#13294A',
            title: 'Billing',
            subtitle: 'Subscription and payment history',
            onPress: () => navigate('subscription'),
          },
        ]}
      />
    </>
  );
}
