import React, { useMemo, useState } from 'react';
import { Pressable, RefreshControl, Text, View } from 'react-native';
import { Check, Crown, Sprout, Zap, type LucideIcon } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import {
  GlassButton,
  GlassGradient,
  GlassHeader,
  GlassScreen,
  GlassSegmented,
  GlassTextField,
} from '@/shared/components/glass';
import { LEGAL_URLS } from '@/shared/constants/legalUrls';
import type { GlassTheme } from '@/shared/theme/glass';
import { openUrl } from '@/shared/utils/openUrl';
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

type TierLook = {
  icon: LucideIcon;
  iconColor: string;
  tileColor: string;
  surface: readonly [top: string, bottom: string];
  border: string;
  borderSelected: string;
  ink: string;
  soft: string;
  muted: string;
  check: string;
  badge: { color: string; bg: string };
};

const PRO_GOLD = '#E5B54A';
const PRO_GOLD_TEXT = '#F2CF7A';

/**
 * Card look per tier, progressively richer: Free is minimal and neutral, Plus carries the amber accent, and Pro is
 * premium navy and gold. Pro keeps its navy surface in both themes, so its text colours are fixed rather than themed.
 */
function tierLook(code: PlanCode, g: GlassTheme): TierLook {
  if (code === 'pro') {
    return {
      icon: Crown,
      iconColor: PRO_GOLD_TEXT,
      tileColor: 'rgba(229, 181, 74, 0.16)',
      surface: ['#1B2F5A', '#0C1730'],
      border: 'rgba(229, 181, 74, 0.45)',
      borderSelected: PRO_GOLD,
      ink: '#F5F7FB',
      soft: '#CBD4E5',
      muted: '#A7B2C8',
      check: PRO_GOLD_TEXT,
      badge: { color: PRO_GOLD_TEXT, bg: 'rgba(229, 181, 74, 0.18)' },
    };
  }
  const themed = { ink: g.ink, soft: g.inkSoft, muted: g.muted };
  if (code === 'plus') {
    return {
      ...themed,
      icon: Zap,
      iconColor: g.fg(g.amber),
      tileColor: g.tint('#16335E'),
      surface: [g.tint('#0F1F3A'), g.card],
      border: 'rgba(61, 169, 245, 0.45)',
      borderSelected: g.amber,
      check: g.amberText,
      badge: { color: g.amberText, bg: 'rgba(46, 140, 240, 0.18)' },
    };
  }
  return {
    ...themed,
    icon: Sprout,
    iconColor: g.inkSoft,
    tileColor: g.glassWhite(0.07),
    surface: [g.cardTop, g.card],
    border: g.line,
    borderSelected: g.inkSoft,
    check: g.inkSoft,
    badge: { color: g.ink, bg: g.glassWhite(0.08) },
  };
}

function TierBadge({ text, color, bg }: { text: string; color: string; bg: string }) {
  const { s } = useSubscriptionStyles();
  return (
    <View style={[s.tierBadge, { backgroundColor: bg }]}>
      <Text style={[s.tierBadgeText, { color }]}>{text}</Text>
    </View>
  );
}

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
  const look = tierLook(plan.code, g);
  const Icon = look.icon;
  const copy = PLAN_PRESENTATION[plan.code];
  const amount = priceFor(plan, period);
  const free = plan.prices.length === 0;
  const priceText = free ? formatInr(0) : amount != null ? formatInr(amount) : '—';
  const benefits = [...planUsageHighlights(plan, plans), ...copy.highlights];

  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      accessibilityLabel={`${plan.name}, ${copy.tagline}, ${priceText}${free ? ', free forever' : period === 'monthly' ? ' per month' : ' per year'}`}
      onPress={onSelect}
      style={({ pressed }) => [
        s.planCard,
        { borderColor: selected ? look.borderSelected : look.border, borderWidth: selected ? 1.5 : 1 },
        pressed && { opacity: 0.92 },
      ]}
    >
      <GlassGradient stops={[[0, look.surface[0]], [1, look.surface[1]]]} />
      <View style={s.planHead}>
        <View style={[s.tile, { backgroundColor: look.tileColor }]}>
          <Icon size={u(21)} color={look.iconColor} strokeWidth={2.1} />
        </View>
        <View style={[s.flex, { gap: u(4) }]}>
          <View style={[s.row, s.gapSm, { flexWrap: 'wrap' }]}>
            <Text style={[s.planTitle, { color: look.ink }]}>{plan.name}</Text>
            {copy.badge ? <TierBadge text={copy.badge} {...look.badge} /> : null}
            {current ? <TierBadge text="Current plan" color={look.soft} bg={g.glassWhite(0.08)} /> : null}
          </View>
          <Text style={[s.body, { color: look.soft }]}>{copy.tagline}</Text>
        </View>
        <View style={[s.radio, { borderColor: selected ? look.borderSelected : look.muted }]}>
          {selected ? <View style={[s.radioDot, { backgroundColor: look.borderSelected }]} /> : null}
        </View>
      </View>

      <View>
        <Text style={[s.price, { color: look.ink }]}>
          {priceText}
          {!free ? (
            <Text style={[s.priceUnit, { color: look.muted }]}> / {period === 'monthly' ? 'month' : 'year'}</Text>
          ) : null}
        </Text>
        {free ? <Text style={[s.caption, { color: look.muted }]}>Free forever</Text> : null}
        {!free && period === 'yearly' && amount != null ? (
          <Text style={[s.caption, { color: look.muted }]}>
            ≈ {formatInr(monthlyEquivalentMinor(amount))} / month, billed yearly
          </Text>
        ) : null}
      </View>

      <View style={[s.planDivider, { backgroundColor: look.border }]} />

      <View style={{ gap: u(7) }}>
        <Text style={[s.planIncludes, { color: look.ink }]}>{copy.includes}</Text>
        {benefits.map((h) => (
          <View key={h} style={s.feature}>
            <Check size={u(14)} color={look.check} strokeWidth={2.4} />
            <Text style={[s.featureText, { color: look.soft }]}>{h}</Text>
          </View>
        ))}
      </View>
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
  // Default to the Recommended plan (Plus), or the next tier up from the member's current plan.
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
  // A member without a paid plan can leave on Free; a paid member already has everything Free includes.
  const continueFree = isFree && !pending && (currentTier == null || currentTier === 0);

  const ctaTitle = pending
    ? `${pending.requestedPlan.name} Request Pending`
    : buyable
      ? purchase.isPending
        ? 'Opening Store…'
        : `Upgrade to ${selectedPlan?.name ?? ''} · ${store.pkg?.product.priceString ?? ''}`
    : continueFree
      ? 'Continue for Free'
    : isCurrent
      ? 'Your current plan'
      : isFree
        ? 'Included in your plan'
        : !upgrade && currentTier != null
          ? 'Included in your plan'
          : createRequest.isPending
            ? 'Sending Request…'
            : `Request ${selectedPlan?.name ?? ''} Access`;
  const footerNote = pending
    ? 'The FitOnus team will review it and notify you. Tap to see or cancel it.'
    : store.enabled
      ? storeNote(billingStore())
    : continueFree
      ? 'Every AI feature is included. Upgrade anytime for a larger allowance.'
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
      header={<GlassHeader onBack={goBack} title="Choose Your Plan" />}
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
            disabled={buyable ? storeBusy : !pending && !canRequest && !continueFree}
            onPress={pending ? () => navigate('accessRequests') : buyable ? buy : continueFree ? goBack : submit}
            accessibilityLabel={!pending && !canRequest && !isCurrent && !isFree && upgrade ? `${ctaTitle}. Not available yet` : ctaTitle}
          />
          <Text style={s.footerNote}>{footerNote}</Text>
          {/* Padded hit areas: Android drops touches outside this row, so a slop past its edges never reached the short links. */}
          <View style={s.footerLinks}>
            {store.enabled ? (
              <>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ disabled: storeBusy }}
                  disabled={storeBusy}
                  onPress={restorePurchases}
                  style={({ pressed }) => [s.footerLinkHit, pressed && s.footerLinkPressed]}
                >
                  <Text style={s.footerLink}>{restore.isPending ? 'Restoring…' : 'Restore Purchases'}</Text>
                </Pressable>
                <Text style={s.footerDot}>·</Text>
              </>
            ) : null}
            <Pressable
              accessibilityRole="link"
              accessibilityLabel="Terms of Service"
              onPress={() => void openUrl(LEGAL_URLS.terms)}
              style={({ pressed }) => [s.footerLinkHit, pressed && s.footerLinkPressed]}
            >
              <Text style={s.footerLink}>Terms</Text>
            </Pressable>
            <Text style={s.footerDot}>·</Text>
            <Pressable
              accessibilityRole="link"
              accessibilityLabel="Privacy Policy"
              onPress={() => void openUrl(LEGAL_URLS.privacy)}
              style={({ pressed }) => [s.footerLinkHit, pressed && s.footerLinkPressed]}
            >
              <Text style={s.footerLink}>Privacy</Text>
            </Pressable>
          </View>
        </View>
      }
    >
      <View style={s.plansHero}>
        <Text style={s.plansHeroTitle} accessibilityRole="header">
          Find your fit.{'\n'}Unlock your potential.
        </Text>
        <Text style={s.plansHeroBody}>Choose the right plan for your fitness journey.</Text>
      </View>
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
        Every plan includes all FitOnus AI features; plans differ only in how much AI you can use each day and
        week. AI usage limits apply to every plan, and some AI tools also have their own daily limits. See Usage for
        your current limits and reset times.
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
