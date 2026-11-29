import React from 'react';
import { RefreshControl, Text, View } from 'react-native';
import { CalendarX, Check, Crown } from 'lucide-react-native';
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
import { useMySubscription } from '../hooks/use-subscription';
import { formatFullDate, hasEnded } from '../utils/subscription-format';
import { useSubscriptionStyles } from './subscription.styles';

/** Shown when a subscription or complimentary grant has ended: what changed and how to continue. */
export function SubscriptionExpiredScreen() {
  const { s, u, g } = useSubscriptionStyles();
  const { goBack, navigate } = useNavigation();
  const me = useMySubscription();
  const now = useNow();

  let body: React.ReactNode;
  if (me.isPending) {
    body = <GlassLoading message="Checking your subscription…" />;
  } else if (me.isError) {
    body = <GlassError body="We couldn’t check your subscription." onRetry={() => void me.refetch()} />;
  } else if (!me.data.available) {
    body = (
      <GlassCard>
        <GlassEmpty icon={Crown} title="Subscription details aren’t available yet" />
      </GlassCard>
    );
  } else {
    const sub = me.data.data.subscription;
    if (!sub || !hasEnded(sub, now)) {
      body = (
        <GlassCard>
          <GlassEmpty
            icon={Crown}
            title={sub ? 'Your subscription is active' : 'No subscription has ended'}
            body={sub ? 'Nothing has expired on your account.' : 'You’re on the Free plan.'}
            actionLabel="View Subscription"
            onAction={() => navigate('subscription')}
          />
        </GlassCard>
      );
    } else {
      const complimentary = sub.grantType === 'complimentary';
      const title =
        sub.status === 'revoked'
          ? 'Your plan access was removed'
          : complimentary
            ? 'Your complimentary access has ended'
            : 'Your subscription has ended';
      const changes = [
        'AI features use the Free plan’s allowance',
        'Your workouts, meals and progress are kept',
        'You can choose a plan again at any time',
      ];
      body = (
        <>
          <GlassCard accent>
            <View style={s.hero}>
              <View style={[s.heroIcon, { backgroundColor: g.tint('#4A2E12') }]}>
                <CalendarX size={u(28)} color={g.amber} strokeWidth={2} />
              </View>
              <Text accessibilityRole="header" style={s.heroTitle}>
                {title}
              </Text>
              <Text style={s.heroBody}>Ended {formatFullDate(sub.expiresAt)}.</Text>
            </View>
            <View style={s.divider} />
            <View style={{ gap: u(8) }}>
              {changes.map((c) => (
                <View key={c} style={s.feature}>
                  <Check size={u(14)} color={g.amberText} strokeWidth={2.4} />
                  <Text style={s.featureText}>{c}</Text>
                </View>
              ))}
            </View>
          </GlassCard>
          <View style={s.actions}>
            <GlassButton title="Renew Plan" icon={Crown} onPress={() => navigate('plans')} />
            <GlassButton title="Continue with Free" variant="ghost" onPress={goBack} />
          </View>
        </>
      );
    }
  }

  return (
    <GlassScreen
      tabRoot={false}
      header={<GlassHeader onBack={goBack} title="Subscription Ended" />}
      refreshControl={
        <RefreshControl
          refreshing={me.isRefetching}
          onRefresh={() => void me.refetch()}
          tintColor={g.orange}
          colors={[g.orange]}
        />
      }
    >
      {body}
    </GlassScreen>
  );
}
