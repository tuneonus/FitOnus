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
  GlassTextField,
} from '@/shared/components/glass';
import { showToast } from '@/shared/stores/toastStore';
import { ACCESS_REQUEST_MESSAGE_MAX, PLAN_DISPLAY_ORDER, PLAN_PRESENTATION } from '../constants';
import { useAccessRequests, useCreateAccessRequest, useMySubscription, usePlans } from '../hooks/use-subscription';
import type { BillingPeriod, PlanCode, SubscriptionPlan } from '../types/subscription';
import { accessRequestErrorMessage, isRequestable, pendingRequest } from '../utils/access-requests';
import {
  bestYearlySaving,
  formatInr,
  monthlyEquivalentMinor,
  priceFor,
} from '../utils/subscription-format';
import { useSubscriptionStyles } from './subscription.styles';
import { classifyPurchaseError, isPaidPlan, storeNote } from '../billing/billing-logic';
import { billingStore } from '../billing/revenuecat-client';
import { usePlanPackage, usePurchasePlan, useRestorePurchases } from '../billing/use-billing';
import { planUsageHighlights } from '../utils/plan-comparison';

const PLAN_ICON: Record<PlanCode, { icon: LucideIcon; color: string; tint: string }> = {
  pro: { icon: Crown, color: '#FFB21E', tint: '#4A2E12' },
  plus: { icon: Zap, color: '#FF9414', tint: '#4A2E12' },
  free: { icon: Leaf, color: '#2ED47A', tint: '#15402B' },
};

// Keep this comparison local to Choose Your Plan; other subscription screens share PLAN_PRESENTATION.
const PLAN_COMPARISON: Record<PlanCode, { tagline: string; includes: string; highlights: string[] }> = {
  pro: {
    tagline: 'For frequent AI support',
    includes: 'Everything in Plus, plus:',
    highlights: [],
  },
  plus: {
    tagline: 'For regular AI support',
    includes: 'Everything in Free, plus:',
    highlights: [],
  },
  free: {
    tagline: 'For getting started',
    includes: 'Included in Free:',
    highlights: [
      'AI Coach chat',
      'Meal photo analysis and voice meal logging',
      'AI workout planning',
      'Core fitness tracking',
    ],
  },
};

function PlanCard({
  plan,
  plans,
  period,
  selected,
  current,
  onSelect,
}: {
  plan: SubscriptionPlan;
  plans: SubscriptionPlan[];
  period: BillingPeriod;
  selected: boolean;
  current: boolean;
  onSelect: () => void;
}) {
  const { s, u, g } = useSubscriptionStyles();
  const look = PLAN_ICON[plan.code];
  const Icon = look.icon;
  const presentation = PLAN_PRESENTATION[plan.code];
  const comparison = PLAN_COMPARISON[plan.code];
  const amount = priceFor(plan, period);
  const free = plan.prices.length === 0;
  const priceText = free ? formatInr(0) : amount != null ? formatInr(amount) : '—';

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
            <Text style={s.body}>{comparison.tagline}</Text>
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
          <Text style={s.body}>{comparison.includes}</Text>
          {[...planUsageHighlights(plan, plans), ...comparison.highlights].map((h) => (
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
  const { goBack, navigate } = useNavigation();
  const { plans, refetch, isRefetching, currentPlanCode, fromApi } = usePlans();
  const me = useMySubscription();
  const requests = useAccessRequests();
  const createRequest = useCreateAccessRequest();
  const [message, setMessage] = useState('');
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
  const currentTier = me.data?.available
    ? me.data.data.plan.tierRank
    : (plans.find((p) => p.code === currentCode)?.tierRank ?? null);
  const pending = pendingRequest(requests.items);
  // Requests need the real plan catalogue and the access-request API; the fallback catalogue is display only.
  const requestsOn = fromApi && requests.available === true;
  const upgrade = !!selectedPlan && isRequestable(selectedPlan, currentTier);
  const canRequest = requestsOn && upgrade && !pending && !createRequest.isPending;

  // M08-A/C: when the build sells through a store (Test Store or Google Play), an upgrade is bought instead of requested. The plan itself
  // only changes when the backend reports it.
  const store = usePlanPackage(selected, period);
  const purchase = usePurchasePlan();
  const restore = useRestorePurchases();
  const storeBusy = purchase.isPending || restore.isPending;
  const buyable = store.enabled && !!store.pkg && upgrade && !pending;

  const ctaTitle = pending
    ? `${pending.requestedPlan.name} Request Pending`
    : buyable
      ? purchase.isPending
        ? 'Opening Store…'
        : `Subscribe to ${selectedPlan?.name ?? ''} · ${store.pkg?.product.priceString ?? ''}`
    : isCurrent
      ? 'Your current plan'
      : isFree
        ? 'Free is always included'
        : !upgrade && currentTier != null
          ? 'Included in your plan'
          : createRequest.isPending
            ? 'Sending Request…'
            : `Request ${selectedPlan?.name ?? ''} Access`;
  const footerNote = pending
    ? 'The FitOnus team will review it and notify you. Tap to see or cancel it.'
    : store.enabled
      ? storeNote(billingStore())
    : requestsOn || isCurrent || isFree
      ? 'Plans are granted by the FitOnus team for now.'
      : 'Access requests aren’t available yet. Plans are granted by the FitOnus team for now.';

  const submit = () => {
    if (!selectedPlan || !canRequest) return;
    createRequest.mutate(
      { planCode: selectedPlan.code, message },
      {
        onSuccess: (request) => {
          setMessage('');
          showToast({ message: `${request.requestedPlan.name} request sent. We’ll notify you when it’s reviewed.` });
          navigate('accessRequests');
        },
        onError: (error) => showToast({ message: accessRequestErrorMessage(error, 'Couldn’t send your request. Please try again.') }),
      },
    );
  };

  const buy = () => {
    if (!buyable || storeBusy || !isPaidPlan(selected)) return;
    purchase.mutate(
      { plan: selected, period },
      {
        onSuccess: (outcome) => {
          if (outcome === 'confirmed') {
            showToast({ message: `You’re on ${selectedPlan?.name ?? 'your new plan'} now.` });
            navigate('subscription');
          } else {
            showToast({ message: 'Purchase received. Your plan will update once FitOnus confirms it.' });
          }
        },
        onError: (error) => showToast({ message: classifyPurchaseError(error).message }),
      },
    );
  };

  const restorePurchases = () => {
    if (storeBusy) return;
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
  };

  return (
    <GlassScreen
      tabRoot={false}
      header={<GlassHeader onBack={goBack} title="Choose Your Plan" subtitle="Find the AI access that fits your routine" />}
      refreshControl={
        <RefreshControl
          refreshing={isRefetching}
          onRefresh={() => {
            void refetch();
            void me.refetch();
            void requests.refetch();
          }}
          tintColor={g.orange}
          colors={[g.orange]}
        />
      }
      footer={
        <View>
          {/* Enabled for an upgrade when the access-request API answers; a pending request opens its history. */}
          <GlassButton
            title={ctaTitle}
            variant={pending ? 'outline' : 'primary'}
            disabled={buyable ? storeBusy : !pending && !canRequest}
            onPress={pending ? () => navigate('accessRequests') : buyable ? buy : submit}
            accessibilityLabel={!pending && !canRequest && !isCurrent && !isFree && upgrade ? `${ctaTitle}. Not available yet` : ctaTitle}
          />
          <Text style={s.footerNote}>{footerNote}</Text>
          {store.enabled ? (
            <GlassButton
              title={restore.isPending ? 'Restoring…' : 'Restore Purchases'}
              variant="ghost"
              disabled={storeBusy}
              onPress={restorePurchases}
            />
          ) : null}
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
            plans={plans}
            period={period}
            selected={plan.code === selected}
            current={plan.code === currentCode}
            onSelect={() => setPicked(plan.code)}
          />
        ))}
      </View>
      <Text style={s.note}>
        AI usage limits apply to every plan. Comparisons show plan allowances; different AI tools use them at
        different rates and may have separate daily limits. See Usage for your current limits and reset times.
      </Text>
      {requestsOn && upgrade && !pending && !buyable ? (
        <GlassTextField
          label="Note for the FitOnus team (optional)"
          placeholder="Tell us how you’ll use more AI"
          value={message}
          onChangeText={setMessage}
          maxLength={ACCESS_REQUEST_MESSAGE_MAX}
          multiline
          editable={!createRequest.isPending}
        />
      ) : null}
    </GlassScreen>
  );
}
