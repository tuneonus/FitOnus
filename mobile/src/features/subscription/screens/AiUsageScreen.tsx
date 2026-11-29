import React, { useEffect, useState } from 'react';
import { RefreshControl, Text, View } from 'react-native';
import { Gauge, Sparkles, Timer } from 'lucide-react-native';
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
  GlassSegmented,
} from '@/shared/components/glass';
import { ProgressRing } from '@/shared/components/charts/ProgressRing';
import { UsageBar } from '../components/UsageBar';
import { UsageWarningBanner } from '../components/UsageWarningBanner';
import { UpgradeSheet } from '../components/UpgradeSheet';
import { featureIcon } from '../components/feature-icons';
import { useNow } from '../hooks/use-now';
import { useAiUsage, useMySubscription } from '../hooks/use-subscription';
import type { AllowancePeriod, AllowanceWindow } from '../types/subscription';
import {
  bindingWindow,
  featureLabel,
  formatCountdown,
  formatResetDate,
  formatUnits,
  isExhausted,
  periodLabel,
  remainingUnits,
  usagePercent,
  warningLevel,
} from '../utils/subscription-format';
import { usageColor, useSubscriptionStyles } from './subscription.styles';

function WindowSummary({ w, now }: { w: AllowanceWindow; now: number }) {
  const { s, u, g } = useSubscriptionStyles();
  const pct = usagePercent(w);
  const color = usageColor(g, warningLevel(pct));
  const left = remainingUnits(w);
  const countdown = formatCountdown(w.resetsAt, now);

  return (
    <GlassCard>
      <View style={s.ringCard}>
        <ProgressRing size={u(112)} strokeWidth={u(10)} value={(pct ?? 0) / 100} color={color} trackColor={g.track}>
          <Text style={s.ringPct}>{pct != null ? `${pct}%` : '—'}</Text>
          <Text style={s.ringLabel}>Used</Text>
        </ProgressRing>
        <View style={s.flex}>
          <Text style={s.statLabel}>{periodLabel(w.period)} AI allowance</Text>
          <Text style={s.statBig}>
            {w.unitsUsed}
            {w.unitLimit != null ? ` / ${w.unitLimit}` : ''}
            <Text style={s.statUnit}> units</Text>
          </Text>
          <View style={s.divider} />
          <View style={[s.row, s.gapMd]}>
            <View style={s.flex}>
              <Text style={s.statLabel}>Remaining</Text>
              <Text style={s.statSmall}>
                {left != null ? left : '—'}
                {left != null ? <Text style={s.statUnit}> units</Text> : null}
              </Text>
            </View>
            <View style={s.flex}>
              <Text style={s.statLabel}>Resets on</Text>
              <Text style={s.statSmall}>{formatResetDate(w.resetsAt)}</Text>
            </View>
          </View>
        </View>
      </View>
      <View style={[s.meta, { marginTop: u(12) }]}>
        <View style={s.metaItem}>
          <Timer size={u(13)} color={g.muted} strokeWidth={2} />
          <Text style={s.metaText}>{countdown ? `Resets in ${countdown}` : 'Resetting now'}</Text>
        </View>
        {w.unitLimit == null ? <Text style={s.metaText}>No allowance set for this window yet</Text> : null}
      </View>
    </GlassCard>
  );
}

export function AiUsageScreen() {
  const { s, u, g } = useSubscriptionStyles();
  const { goBack, navigate } = useNavigation();
  const usage = useAiUsage();
  const me = useMySubscription();
  const now = useNow();
  const [picked, setPicked] = useState<AllowancePeriod | null>(null);

  const data = usage.data?.available ? usage.data.data : null;
  const windows = data?.windows ?? [];
  const binding = bindingWindow(windows);
  const selected = windows.find((w) => w.period === picked) ?? binding;
  // Both windows are enforced: surface another window that has run out even while this one is shown.
  const otherExhausted = windows.filter((w) => w !== selected && isExhausted(w));
  const currentPlan = me.data?.available ? me.data.data.plan.code : null;
  const isTopTier = currentPlan === 'pro';
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const openUpgrade = isTopTier ? undefined : () => setUpgradeOpen(true);
  const openLimit = () => navigate('aiLimitReached');

  // A window that has reset needs fresh numbers.
  const { refetch } = usage;
  const anyReset = windows.some((w) => Date.parse(w.resetsAt) <= now);
  useEffect(() => {
    if (anyReset) void refetch();
  }, [anyReset, now, refetch]);

  const header = (
    <GlassHeader onBack={goBack} title="AI Usage" subtitle="Weighted AI units across your weekly and monthly allowances" />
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
          body="Weekly and monthly AI allowances will show here once they are switched on. Your current daily AI limits still apply."
          actionLabel="View plans"
          onAction={() => navigate('plans')}
        />
      </GlassCard>
    );
  } else if (!selected) {
    body = (
      <GlassCard>
        <GlassEmpty icon={Gauge} title="No AI allowance on your plan yet" body="Your current daily AI limits still apply." />
      </GlassCard>
    );
  } else {
    const maxFeature = Math.max(1, ...(data.byFeature ?? []).map((f) => f.unitsUsed));
    body = (
      <>
        {windows.length > 1 ? (
          <GlassSegmented
            label="Allowance window"
            options={windows.map((w) => [w.period, periodLabel(w.period)] as const)}
            value={selected.period}
            onChange={setPicked}
          />
        ) : null}

        <WindowSummary w={selected} now={now} />

        <UsageWarningBanner window={selected} now={now} onUpgrade={openUpgrade} onLimitDetails={openLimit} />
        {otherExhausted.map((w) => (
          <UsageWarningBanner key={w.period} window={w} now={now} onUpgrade={openUpgrade} onLimitDetails={openLimit} />
        ))}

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
                        <Text style={s.featureUnits}>{formatUnits(f.unitsUsed)}</Text>
                      </View>
                      <UsageBar thin percent={(f.unitsUsed / maxFeature) * 100} color={g.amber} />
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
            AI pauses when either your weekly or monthly allowance runs out. Answers served from cache use no units,
            and daily fair-use limits still apply.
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
        open={upgradeOpen}
        onClose={() => setUpgradeOpen(false)}
        window={selected}
        currentPlan={currentPlan}
        now={now}
      />
    </GlassScreen>
  );
}
