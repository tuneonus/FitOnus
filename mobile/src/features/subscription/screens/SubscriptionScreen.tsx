import React from 'react';
import { RefreshControl, Text, View } from 'react-native';
import { Crown, Gauge, Gift, Receipt, RotateCcw, Send, Settings2, Sparkles } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import {
  GlassButton,
  GlassCard,
  GlassEmpty,
  GlassError,
  GlassHeader,
  GlassList,
  GlassLoading,
  GlassPill,
  GlassScreen,
  GlassSectionHeader,
} from '@/shared/components/glass';
import { useNow } from '../hooks/use-now';
import { useAccessRequests, useMySubscription } from '../hooks/use-subscription';
import { pendingRequest } from '../utils/access-requests';
import {
  billingPeriodLabel,
  formatFullDate,
  hasEnded,
  providerLabel,
  subscriptionStatus,
} from '../utils/subscription-format';
import { useSubscriptionStyles } from './subscription.styles';
import { showToast } from '@/shared/stores/toastStore';
import { classifyPurchaseError } from '../billing/billing-logic';
import { isBillingEnabled } from '../billing/revenuecat-client';
import { useManageSubscription, useRestorePurchases } from '../billing/use-billing';

function Detail({ label, value }: { label: string; value: string }) {
  const { s } = useSubscriptionStyles();
  return (
    <View style={s.detailRow} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={s.detailLabel}>{label}</Text>
      <Text style={s.detailValue}>{value}</Text>
    </View>
  );
}

/** Current subscription, complimentary access and links to plans, AI usage and billing history. */
export function SubscriptionScreen() {
  const { s, u, g } = useSubscriptionStyles();
  const { goBack, navigate } = useNavigation();
  const me = useMySubscription();
  const requests = useAccessRequests();
  const pending = pendingRequest(requests.items);
  const now = useNow();
  const billingOn = isBillingEnabled();
  const manage = useManageSubscription();
  const restore = useRestorePurchases();
  const storeSub = me.data?.available && me.data.data.subscription?.provider === 'revenuecat';

  // Store rows (M08-A, development builds with a Test Store key). Cancelling happens in the store; the plan shown
  // above only changes when the backend reports it.
  const manageRow = {
    key: 'manage',
    icon: Settings2,
    color: g.blue,
    tint: '#16335E',
    title: 'Manage or Cancel Subscription',
    subtitle: 'Opens your store subscription settings',
    onPress: () => {
      if (manage.isPending) return;
      manage.mutate(undefined, {
        onSuccess: (opened) => {
          if (!opened) showToast({ message: 'Test Store subscriptions are cancelled from the RevenueCat dashboard.' });
        },
        onError: (error) => showToast({ message: classifyPurchaseError(error).message }),
      });
    },
  };
  const restoreRow = {
    key: 'restore',
    icon: RotateCcw,
    color: g.green,
    tint: '#15402B',
    title: 'Restore Purchases',
    subtitle: restore.isPending ? 'Restoring…' : 'Recover a subscription bought on this account',
    onPress: () => {
      if (restore.isPending) return;
      restore.mutate(undefined, {
        onSuccess: (outcome) =>
          showToast({
            message:
              outcome === 'nothing_to_restore'
                ? 'No purchases to restore for this account.'
                : outcome === 'confirmed'
                  ? 'Purchases restored.'
                  : 'Purchases restored. Your plan will update once FitOnus confirms it.',
          }),
        onError: (error) => showToast({ message: classifyPurchaseError(error).message }),
      });
    },
  };
  const storeRows = billingOn ? (storeSub ? [manageRow, restoreRow] : [restoreRow]) : [];

  const links = (
    <GlassList
      rows={[
        {
          key: 'plans',
          icon: Crown,
          color: g.amber,
          tint: '#4A2E12',
          title: 'Change Plan',
          subtitle: 'Free, Plus and Pro',
          onPress: () => navigate('plans'),
        },
        {
          key: 'usage',
          icon: Gauge,
          color: g.blue,
          tint: '#16335E',
          title: 'AI Usage',
          subtitle: 'Weekly and monthly allowances',
          onPress: () => navigate('aiUsage'),
        },
        {
          key: 'billing',
          icon: Receipt,
          color: g.green,
          tint: '#15402B',
          title: 'Billing History',
          subtitle: 'Payments and complimentary grants',
          onPress: () => navigate('billingHistory'),
        },
        {
          key: 'requests',
          icon: Send,
          color: g.orange,
          tint: '#4A2E12',
          title: 'Plan Requests',
          subtitle: pending ? `${pending.requestedPlan.name} request pending review` : 'Your requests for Plus and Pro',
          badge: pending ? { text: 'Pending', tone: 'warn' } : undefined,
          onPress: () => navigate('accessRequests'),
        },
        ...storeRows,
      ]}
    />
  );

  let body: React.ReactNode;
  if (me.isPending) {
    body = <GlassLoading message="Loading your subscription…" />;
  } else if (me.isError) {
    body = <GlassError body="We couldn’t load your subscription." onRetry={() => void me.refetch()} />;
  } else if (!me.data.available) {
    body = (
      <>
        <GlassCard>
          <GlassEmpty
            icon={Crown}
            title="Subscription details aren’t available yet"
            body="Your plan and access details will appear here once subscriptions are switched on."
          />
        </GlassCard>
        {links}
      </>
    );
  } else {
    const { plan, subscription: sub } = me.data.data;
    const status = sub ? subscriptionStatus(sub, now) : null;
    const ended = sub ? hasEnded(sub, now) : false;
    body = (
      <>
        <GlassSectionHeader title="Current Plan" />
        <GlassCard accent>
          <View style={[s.row, s.gapMd]}>
            <View style={s.tile}>
              <Crown size={u(22)} color={g.amber} strokeWidth={2.1} />
            </View>
            <View style={s.flex}>
              <Text style={s.planName}>{plan.name}</Text>
              <Text style={s.caption}>{status?.detail ?? 'Limited AI access'}</Text>
            </View>
            {status ? <GlassPill text={status.label} tone={status.tone} /> : <GlassPill text="Free" />}
          </View>
          {sub ? (
            <>
              <View style={s.divider} />
              <Detail label="Billing period" value={billingPeriodLabel(sub.billingPeriod)} />
              <Detail label="Started" value={formatFullDate(sub.startsAt)} />
              <Detail label={ended ? 'Ended' : sub.autoRenew ? 'Renews' : 'Access until'} value={formatFullDate(sub.expiresAt)} />
              <Detail label="Source" value={providerLabel(sub.provider)} />
            </>
          ) : null}
          {ended ? (
            <GlassButton
              title="See What Changed"
              variant="outline"
              onPress={() => navigate('subscriptionExpired')}
              style={s.cta}
            />
          ) : null}
        </GlassCard>

        {sub?.grantType === 'complimentary' ? (
          <>
            <GlassSectionHeader title="Complimentary Access" />
            <GlassCard>
              <View style={[s.row, s.gapMd]}>
                <View style={[s.tile, { backgroundColor: g.tint('#15402B') }]}>
                  <Gift size={u(20)} color={g.fg(g.green)} strokeWidth={2.1} />
                </View>
                <View style={s.flex}>
                  <Text style={s.planTitle}>Complimentary {plan.name} access</Text>
                  <Text style={s.caption}>Granted by the FitOnus team · no payment needed</Text>
                </View>
              </View>
              <View style={s.divider} />
              <Detail label="Granted" value={formatFullDate(sub.startsAt)} />
              <Detail label={ended ? 'Ended' : 'Ends'} value={formatFullDate(sub.expiresAt)} />
            </GlassCard>
          </>
        ) : null}

        {links}

        <View style={[s.row, s.gapSm, { alignItems: 'flex-start' }]}>
          <Sparkles size={u(13)} color={g.amberText} strokeWidth={2.2} />
          <Text style={[s.note, s.flex]}>
            {billingOn
              ? 'Test Store purchases use no real payment. Your plan changes once FitOnus confirms them.'
              : 'Plans are granted by the FitOnus team for now.'}
          </Text>
        </View>
      </>
    );
  }

  return (
    <GlassScreen
      tabRoot={false}
      header={<GlassHeader onBack={goBack} title="Subscription" subtitle="Your plan, access and billing" />}
      refreshControl={
        <RefreshControl
          refreshing={me.isRefetching}
          onRefresh={() => {
            void me.refetch();
            void requests.refetch();
          }}
          tintColor={g.orange}
          colors={[g.orange]}
        />
      }
    >
      {body}
    </GlassScreen>
  );
}
