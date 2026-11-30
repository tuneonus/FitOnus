import React, { useEffect } from 'react';
import { RefreshControl, Text, View } from 'react-native';
import { BotOff, Crown, Gauge, Timer } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import {
  GlassButton,
  GlassCard,
  GlassEmpty,
  GlassError,
  GlassHeader,
  GlassLoading,
  GlassScreen,
} from '@/shared/components/glass';
import { useNow } from '../hooks/use-now';
import { useAiUsage, useMySubscription } from '../hooks/use-subscription';
import { useAllowanceGateStore } from '../stores/allowance-gate-store';
import {
  formatCountdown,
  formatResetTimestamp,
  isExhausted,
  periodLabel,
  remainingUnits,
  usagePercent,
} from '../utils/subscription-format';
import { useSubscriptionStyles } from './subscription.styles';

/** Dedicated 100% state: which allowance ran out, when AI comes back, and the ways forward. */
export function AiLimitReachedScreen() {
  const { s, u, g } = useSubscriptionStyles();
  const { goBack, navigate } = useNavigation();
  const usage = useAiUsage();
  const me = useMySubscription();
  const now = useNow();
  const isTopTier = me.data?.available && me.data.data.plan.code === 'pro';

  const block = useAllowanceGateStore((state) => state.block);
  const data = usage.data?.available ? usage.data.data : null;
  const windows = data?.windows ?? [];
  const required = data?.featureWeights?.find((f) => f.feature === block?.action)?.units;
  const exhausted = windows.filter((w) => w.unitLimit != null && Date.parse(w.resetsAt) > now &&
    (isExhausted(w) || (required != null && (remainingUnits(w) ?? Infinity) < required)));
  // AI resumes only once every exhausted window has reset.
  const resumesAt = exhausted.reduce<string | null>(
    (latest, w) => (!latest || Date.parse(w.resetsAt) > Date.parse(latest) ? w.resetsAt : latest),
    null,
  );
  const countdown = resumesAt ? formatCountdown(resumesAt, now) : null;

  const { refetch } = usage;
  useEffect(() => {
    if (resumesAt && countdown == null) void refetch();
  }, [resumesAt, countdown, refetch]);

  let body: React.ReactNode;
  if (usage.isPending) {
    body = <GlassLoading message="Checking your AI allowance…" />;
  } else if (usage.isError) {
    body = <GlassError body="We couldn’t check your AI allowance." onRetry={() => void usage.refetch()} />;
  } else if (!usage.data?.available) {
    body = (
      <GlassCard>
        <GlassEmpty
          icon={Gauge}
          title="AI allowances aren’t available yet"
          body="Your current daily AI limits still apply."
          actionLabel="View plans"
          onAction={() => navigate('plans')}
        />
      </GlassCard>
    );
  } else if (!exhausted.length) {
    body = (
      <GlassCard>
        <GlassEmpty
          icon={Gauge}
          title="Your AI allowance is available"
          body="Your current allowance can cover this AI request."
          actionLabel="View AI usage"
          onAction={() => navigate('aiUsage')}
        />
      </GlassCard>
    );
  } else {
    const which = exhausted.map((w) => w.period).join(' and ');
    body = (
      <>
        <GlassCard accent>
          <View style={s.hero}>
            <View style={[s.heroIcon, { backgroundColor: g.tint('#4A1E2A') }]}>
              <BotOff size={u(30)} color={g.fg('#FF7A8A')} strokeWidth={2} />
            </View>
            <Text accessibilityRole="header" style={s.heroTitle}>
              AI Limit Reached
            </Text>
            <Text style={s.heroBody}>
              Your {which} AI allowance cannot cover this request. It resets by {formatResetTimestamp(resumesAt!)}.
              Tracking and manual logging keep working.
            </Text>
          </View>
          <View style={s.divider} />
          {exhausted.map((w) => (
            <View key={w.period} style={s.detailRow}>
              <Text style={s.detailLabel}>{periodLabel(w.period)} allowance</Text>
              <Text style={s.detailValue}>
                {usagePercent(w)}% used · resets {formatResetTimestamp(w.resetsAt)}
              </Text>
            </View>
          ))}
          <View style={[s.metaItem, { marginTop: u(6) }]}>
            <Timer size={u(13)} color={g.muted} strokeWidth={2} />
            <Text style={s.metaText}>{countdown ? `AI available again in ${countdown}` : 'Resetting now'}</Text>
          </View>
        </GlassCard>

        <View style={s.actions}>
          {!isTopTier ? <GlassButton title="Upgrade Plan" icon={Crown} onPress={() => navigate('plans')} /> : null}
          <GlassButton title="View Plan Details" variant="outline" onPress={() => navigate('subscription')} />
          <GlassButton title="View AI Usage" variant="ghost" onPress={() => navigate('aiUsage')} />
        </View>
      </>
    );
  }

  return (
    <GlassScreen
      tabRoot={false}
      header={<GlassHeader onBack={goBack} title="AI Limit" subtitle="Your AI allowance" />}
      refreshControl={
        <RefreshControl
          refreshing={usage.isRefetching}
          onRefresh={() => void usage.refetch()}
          tintColor={g.orange}
          colors={[g.orange]}
        />
      }
    >
      {body}
    </GlassScreen>
  );
}
