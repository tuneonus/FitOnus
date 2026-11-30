import React, { useEffect, useState } from 'react';
import { RefreshControl, Text, View } from 'react-native';
import { Gauge, Sparkles } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import {
  GlassButton,
  GlassCard,
  GlassEmpty,
  GlassError,
  GlassHeader,
  GlassLoading,
  GlassScreen,
  GlassSectionHeader,
} from '@/shared/components/glass';
import { UsageBar } from '../components/UsageBar';
import { UsageWarningBanner } from '../components/UsageWarningBanner';
import { UpgradeSheet } from '../components/UpgradeSheet';
import { featureIcon } from '../components/feature-icons';
import { useLimitAction } from '../hooks/use-limit-action';
import { useNow } from '../hooks/use-now';
import { useAiUsage, useMySubscription } from '../hooks/use-subscription';
import type { AllowanceWindow } from '../types/subscription';
import {
  bindingWindow,
  featureLabel,
  formatCountdown,
  formatResetTimestamp,
  formatUpdatedAgo,
  isExhausted,
  periodLabel,
  usagePercent,
  warningLevel,
} from '../utils/subscription-format';
import { usageColor, useSubscriptionStyles } from './subscription.styles';

/** One allowance window as a plan usage limit: name, % used, a thin bar and when it resets. */
function LimitRow({ w, now }: { w: AllowanceWindow; now: number }) {
  const { s, g } = useSubscriptionStyles();
  const pct = usagePercent(w);
  const color = usageColor(g, isExhausted(w) ? 100 : warningLevel(pct, w.warningThresholds), w.warningThresholds);
  const countdown = formatCountdown(w.resetsAt, now);
  const resets = `Resets ${formatResetTimestamp(w.resetsAt)}${countdown ? ` · in ${countdown}` : ''}`;
  return (
    <View
      accessible
      accessibilityLabel={`${periodLabel(w.period)} limit, ${pct != null ? `${pct}% used` : 'no limit set'}. ${resets}`}
    >
      <View style={s.limitHead}>
        <Text style={s.limitTitle}>{periodLabel(w.period)} limit</Text>
        <Text style={s.limitPct}>{pct != null ? `${pct}% used` : 'Not set'}</Text>
      </View>
      <UsageBar percent={pct ?? 0} color={color} />
      <Text style={s.limitSub}>{w.unitLimit == null ? `Limit not enforced · ${resets}` : resets}</Text>
    </View>
  );
}

export function AiUsageScreen() {
  const { s, u, g } = useSubscriptionStyles();
  const { goBack, navigate } = useNavigation();
  const usage = useAiUsage();
  const me = useMySubscription();
  const now = useNow();
  const data = usage.data?.available ? usage.data.data : null;
  const windows = (data?.windows ?? []).filter((w) => w.period === 'daily' || w.period === 'weekly');
  const binding = bindingWindow(windows);
  const updated = formatUpdatedAgo(usage.dataUpdatedAt, now);
  const currentPlan = me.data?.available ? me.data.data.plan.code : null;
  const isTopTier = currentPlan === 'pro';
  const { actionFor } = useLimitAction();
  const [upgradeFor, setUpgradeFor] = useState<AllowanceWindow | null>(null);
  // Renew after an ended subscription; Upgrade only when a higher plan lifts this window's limit.
  const promptFor = (w: AllowanceWindow) => {
    const action = actionFor(w.period, w.unitLimit);
    if (action === 'renew') return { onUpgrade: () => navigate('subscriptionExpired'), upgradeLabel: 'Renew' };
    if (action === 'upgrade') return { onUpgrade: () => setUpgradeFor(w) };
    return {};
  };
  const openLimit = () => navigate('aiLimitReached');

  // A window that has reset needs fresh numbers.
  const { refetch } = usage;
  const anyReset = windows.some((w) => Date.parse(w.resetsAt) <= now);
  useEffect(() => {
    if (anyReset) void refetch();
  }, [anyReset, now, refetch]);

  const header = (
    <GlassHeader onBack={goBack} title="Usage" subtitle="Your plan’s AI usage limits" />
  );

  let body: React.ReactNode;
  if (usage.isPending) {
    body = <GlassLoading message="Loading your AI usage…" />;
  } else if (usage.isError) {
    body = <GlassError body="We couldn’t load your AI usage." onRetry={() => void usage.refetch()} />;
  } else if (!data) {
    body = (
      <GlassCard>
        <GlassEmpty
          icon={Gauge}
          title="AI usage isn’t available yet"
          body="Daily and weekly AI usage will show here when it is available."
          actionLabel="View plans"
          onAction={() => navigate('plans')}
        />
      </GlassCard>
    );
  } else if (!binding) {
    body = (
      <GlassCard>
        <GlassEmpty icon={Gauge} title="No AI allowance on your plan yet" body="Your current daily AI limits still apply." />
      </GlassCard>
    );
  } else {
    const totalFeature = (data.byFeature ?? []).reduce((sum, f) => sum + f.unitsUsed, 0);
    body = (
      <>
        {windows.map((w) => (
          <UsageWarningBanner key={w.period} window={w} now={now} {...promptFor(w)} onLimitDetails={openLimit} />
        ))}

        <GlassSectionHeader title="Plan usage limits" />
        <GlassCard style={{ gap: u(16) }}>
          {windows.map((w) => (
            <LimitRow key={w.period} w={w} now={now} />
          ))}
        </GlassCard>
        {updated ? <Text style={s.note}>Last updated {updated}</Text> : null}

        <GlassSectionHeader title="Usage by Feature" />
        {data.byFeature && data.byFeature.length ? (
          <GlassCard style={{ paddingVertical: u(6) }}>
            {data.byFeature.map((f, i) => {
              const look = featureIcon(f.feature);
              const Icon = look.icon;
              return (
                <View key={f.feature}>
                  {i > 0 ? <View style={[s.divider, { marginVertical: 0 }]} /> : null}
                  <View style={[s.featureRow, s.row, s.gapMd]}>
                    <View style={[s.featureTile, { backgroundColor: g.tint(look.tint) }]}>
                      <Icon size={u(16)} color={g.fg(look.color)} strokeWidth={2.1} />
                    </View>
                    <View style={s.flex}>
                      <View style={s.row}>
                        <Text style={s.featureName} numberOfLines={1}>
                          {featureLabel(f)}
                        </Text>
                        <Text style={s.featureUnits}>{totalFeature > 0 ? Math.floor(f.unitsUsed / totalFeature * 100) : 0}%</Text>
                      </View>
                      <UsageBar thin percent={totalFeature > 0 ? (f.unitsUsed / totalFeature) * 100 : 0} color={g.amber} />
                    </View>
                  </View>
                </View>
              );
            })}
          </GlassCard>
        ) : (
          <Text style={s.note}>A per-feature breakdown isn’t available yet.</Text>
        )}

        <View style={[s.row, s.gapSm, { alignItems: 'flex-start' }]}>
          <Sparkles size={u(13)} color={g.amberText} strokeWidth={2.2} />
          <Text style={[s.note, s.flex]}>
            AI pauses when an enforced allowance runs out or cannot cover the AI tool you choose. Tracking and
            manual logging remain available. Feature percentages show your share of AI usage this month.
          </Text>
        </View>

        {!isTopTier ? <GlassButton title="View Plans" variant="outline" onPress={() => navigate('plans')} /> : null}
      </>
    );
  }

  return (
    <GlassScreen
      tabRoot={false}
      header={header}
      refreshControl={
        <RefreshControl
          refreshing={usage.isRefetching}
          onRefresh={() => {
            void usage.refetch();
            void me.refetch();
          }}
          tintColor={g.orange}
          colors={[g.orange]}
        />
      }
    >
      {body}
      <UpgradeSheet
        open={upgradeFor != null}
        onClose={() => setUpgradeFor(null)}
        window={upgradeFor}
        currentPlan={currentPlan}
        now={now}
      />
    </GlassScreen>
  );
}
