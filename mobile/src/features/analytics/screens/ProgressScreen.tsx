import React, { useEffect } from 'react';
import { View, RefreshControl, StatusBar } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { useTabBarScroll } from '@/app/navigation/TabBarScroll';
import { useHasDeviceData } from '../../health-integration/store/healthStore';
import { progressMetrics, rangeLabels } from '../constants/progress-metrics';
import { useCoachInsights } from '@/features/ai-coach/hooks/use-coach-insights';
import { useProgressStore } from '../store/progressStore';
import { useAdvancedAnalyticsStore } from '../store/advancedAnalyticsStore';
import { WEARABLES_ENABLED } from '@/shared/constants/featureFlags';
import { MetricChips, ProgressHero, RangeSwitch } from '../components/ProgressHero';
import { MetricCard } from '../components/MetricCard';
import { AchievementsCard, ComparisonCard, InsightsCard, ProgressLinks } from '../components/ProgressSections';
import { useProgressStyles } from './progress.styles';

const fmt = (v: number, unit: string) =>
  unit === 'h'
    ? `${Math.floor(v)}h ${Math.round((v % 1) * 60)}m`
    : `${v.toLocaleString()}${unit ? ` ${unit}` : ''}`;

export function ProgressScreen() {
  const insets = useSafeAreaInsets();
  // Scrolling down slides the bottom tab bar away; scrolling up brings it back.
  const onTabBarScroll = useTabBarScroll();
  const { s, g: p } = useProgressStyles();
  const { navigate } = useNavigation();
  const hasDevice = useHasDeviceData();
  const { range, setRange, metric, setMetric } = useProgressStore();

  const {
    analyticsData,
    periodComparison,
    achievements: storeAchievements,
    isRefreshing,
    refreshAll,
    fetchAnalytics,
    fetchPeriodComparison,
    fetchAchievements,
  } = useProgressStore();

  const {
    overview,
    workouts: advWorkouts,
    nutrition: advNutrition,
    hydration: advHydration,
    body: advBody,
    fetchOverview,
    fetchWorkouts: fetchAdvWorkouts,
    fetchNutrition: fetchAdvNutrition,
    fetchHydration: fetchAdvHydration,
    fetchBody: fetchAdvBody,
  } = useAdvancedAnalyticsStore();

  const {
    data: coachInsightsData,
    isLoading: isCoachLoading,
    isError: isCoachError,
    refetch: refetchCoachInsights,
  } = useCoachInsights();

  useEffect(() => {
    fetchAnalytics(metric, range).catch(() => {});
    const period = range === 'W' ? 'week' : 'month';
    fetchPeriodComparison(period).catch(() => {});
    fetchAchievements().catch(() => {});

    // Phase 8 Advanced Analytics fetch
    fetchOverview().catch(() => {});
    if (metric === 'workouts') {
      fetchAdvWorkouts(range).catch(() => {});
    } else if (metric === 'calories' || metric === 'protein') {
      fetchAdvNutrition(range).catch(() => {});
    } else if (metric === 'weight') {
      fetchAdvBody(range).catch(() => {});
    } else if (metric === 'water') {
      fetchAdvHydration(range).catch(() => {});
    }
  }, [
    metric,
    range,
    fetchAnalytics,
    fetchPeriodComparison,
    fetchAchievements,
    fetchOverview,
    fetchAdvWorkouts,
    fetchAdvNutrition,
    fetchAdvHydration,
    fetchAdvBody,
  ]);

  const handleRefresh = async () => {
    await Promise.allSettled([
      fetchAnalytics(metric, range, true),
      fetchPeriodComparison(range === 'W' ? 'week' : 'month', true),
      fetchAchievements(true),
      refetchCoachInsights(),
      fetchOverview(true),
      metric === 'workouts' ? fetchAdvWorkouts(range, true) : Promise.resolve(),
      metric === 'calories' || metric === 'protein'
        ? fetchAdvNutrition(range, true)
        : Promise.resolve(),
      metric === 'weight' ? fetchAdvBody(range, true) : Promise.resolve(),
      metric === 'water' ? fetchAdvHydration(range, true) : Promise.resolve(),
    ]);
  };

  const liveData = analyticsData[`${metric}-${range}`];
  const m = progressMetrics[metric];

  let points = liveData && liveData.points ? liveData.points : [];
  if (points.length === 0) {
    if (metric === 'workouts' && advWorkouts[range]?.frequencySeries) {
      points = advWorkouts[range].frequencySeries.map((s) => ({ label: s.label, value: s.value }));
    } else if (metric === 'calories' && advNutrition[range]?.dailyTrends) {
      points = advNutrition[range].dailyTrends.map((d) => ({
        label: d.label,
        value: Math.round(d.calories),
      }));
    } else if (metric === 'protein' && advNutrition[range]?.dailyTrends) {
      points = advNutrition[range].dailyTrends.map((d) => ({
        label: d.label,
        value: Math.round(d.protein),
      }));
    } else if (metric === 'weight' && advBody[range]?.weightTrend) {
      points = advBody[range].weightTrend.map((d) => ({
        label: d.date.length > 5 ? d.date.slice(5) : d.date,
        value: Number(d.raw.toFixed(1)),
      }));
    } else if (metric === 'water' && advHydration[range]?.points) {
      points = advHydration[range].points.map((p) => ({
        label: p.label,
        value: Math.round(p.amountMl),
      }));
    }
  }

  const hasEmptyPoints = points.length === 0 || points.every((p) => p.value === 0);
  // Without recorded points there is no honest headline value or change to show.
  const noValue = hasEmptyPoints && !liveData?.latestValue;

  const first = liveData ? liveData.firstValue : (points[0]?.value ?? 0);
  const last = liveData ? liveData.latestValue : (points[points.length - 1]?.value ?? 0);
  const delta = liveData ? liveData.delta : last - first;
  const improving = (liveData?.lowerIsBetter ?? m.lowerIsBetter) ? delta < 0 : delta > 0;
  const blocked =
    (m.requiresDevice ||
      (liveData && !liveData.hasDeviceData && ['sleep', 'recovery', 'steps'].includes(metric))) &&
    !hasDevice;

  const comparisonTitle =
    periodComparison?.title ??
    (overview?.period
      ? `Period Comparison (${overview.period})`
      : range === 'W'
        ? 'This Week vs Last Week'
        : 'This Month vs Last Month');

  const advComparisons = overview?.comparisonVsPriorPeriod;
  const comparisonItems =
    advComparisons && advComparisons.length > 0
      ? advComparisons.map((c) => {
          if (c.current !== undefined && c.previous !== undefined) {
            return [c.label, c.current, c.previous, c.better ?? c.isImprovement ?? true] as const;
          }
          let currentStr = c.currentValue !== undefined ? `${c.currentValue}` : '—';
          let priorStr = c.priorValue !== undefined ? `${c.priorValue}` : '—';
          const k = (c.key || c.label || '').toLowerCase();
          if (k.includes('weight') && typeof c.currentValue === 'number') {
            currentStr = `${c.currentValue.toFixed(1)} kg`;
            priorStr =
              typeof c.priorValue === 'number' ? `${c.priorValue.toFixed(1)} kg` : priorStr;
          } else if (k.includes('calories') && typeof c.currentValue === 'number') {
            currentStr = `${Math.round(c.currentValue)} kcal`;
            priorStr =
              typeof c.priorValue === 'number' ? `${Math.round(c.priorValue)} kcal` : priorStr;
          } else if (k.includes('protein') && typeof c.currentValue === 'number') {
            currentStr = `${Math.round(c.currentValue)} g`;
            priorStr =
              typeof c.priorValue === 'number' ? `${Math.round(c.priorValue)} g` : priorStr;
          } else if (k.includes('hydration') && typeof c.currentValue === 'number') {
            currentStr = `${(c.currentValue / 1000).toFixed(1)} L`;
            priorStr =
              typeof c.priorValue === 'number' ? `${(c.priorValue / 1000).toFixed(1)} L` : priorStr;
          }
          return [c.label, currentStr, priorStr, c.isImprovement ?? c.better ?? true] as const;
        })
      : periodComparison && periodComparison.comparisons.length > 0
        ? periodComparison.comparisons.map(
            (c) => [c.label, c.current, c.previous, c.better] as const,
          )
        : ([
            ['Workouts', '—', '—', true],
            ['Weight change', '—', '—', true],
            ['Avg sleep', '—', '—', true],
            ['Avg protein', '—', '—', true],
            ['Avg calories', '—', '—', true],
          ] as const);

  const activeAchievements = storeAchievements ?? [];
  const insights = (coachInsightsData?.insights ?? []).filter((i) => hasDevice || !i.requiresDevice);
  const emptyBody =
    metric === 'workouts'
      ? 'Complete a workout session to see frequency and volume trends.'
      : metric === 'calories' || metric === 'protein'
        ? 'Log meals to track your nutrition and macronutrient targets.'
        : metric === 'water'
          ? 'Log your daily water intake to track hydration consistency.'
          : metric === 'weight'
            ? 'Record your weigh-in to begin tracking weight progression.'
            : WEARABLES_ENABLED
              ? 'Connect wearable health data to display activity metrics.'
              : 'No activity metrics recorded yet.';
  const unitless = m.unit === 'h' ? fmt(last, 'h') : Number(last.toFixed(1)).toLocaleString();
  const deltaText =
    m.unit === 'h'
      ? fmt(Math.abs(delta), 'h')
      : `${delta > 0 ? '+' : '−'}${Math.abs(Number(delta.toFixed(1))).toLocaleString()}${m.unit && m.unit !== 'sessions' ? ` ${m.unit}` : ''}`;

  const nutrition = advNutrition[range];
  const workouts = advWorkouts[range];
  const hydration = advHydration[range];
  const summary =
    (metric === 'calories' || metric === 'protein') && nutrition?.macroSplit?.length
      ? nutrition.macroSplit.map((split) => ({ label: split.label, value: `${split.grams}g (${split.pct}%)` }))
      : metric === 'workouts' && workouts
        ? [
            { label: 'Avg Duration', value: `${workouts.avgDurationMin} min` },
            { label: 'Consistency', value: `${workouts.consistencyPct}%` },
            {
              label: 'Total Volume',
              value:
                workouts.totalVolumeKg >= 1000
                  ? `${(workouts.totalVolumeKg / 1000).toFixed(1)} t`
                  : `${Math.round(workouts.totalVolumeKg)} kg`,
            },
          ]
        : metric === 'water' && hydration
          ? [
              {
                label: 'Daily Avg',
                value:
                  hydration.avgWaterMl >= 1000
                    ? `${(hydration.avgWaterMl / 1000).toFixed(1)} L`
                    : `${hydration.avgWaterMl} ml`,
              },
              { label: 'Goal Adherence', value: `${hydration.adherencePct}%` },
              { label: 'Target', value: `${(hydration.targetWaterMl / 1000).toFixed(1)} L` },
            ]
          : undefined;

  return (
    <View style={s.root}>
      <StatusBar barStyle={p.statusBar} />
      <Animated.ScrollView
        onScroll={onTabBarScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[s.content, { paddingBottom: Math.max(insets.bottom, 12) + 96 }]}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => {
              void handleRefresh();
            }}
            tintColor={p.orange}
            colors={[p.orange]}
          />
        }
      >
        <ProgressHero />
        <View style={s.sections}>
          <RangeSwitch value={range} onChange={setRange} />
          <MetricChips value={metric} onChange={setMetric} />
          <MetricCard
            metric={metric}
            label={m.label}
            rangeLabel={rangeLabels[range]}
            unit={m.unit}
            chart={m.chart}
            points={points}
            latest={noValue ? null : unitless}
            delta={noValue ? 0 : delta}
            deltaText={deltaText}
            improving={improving}
            blocked={Boolean(blocked)}
            empty={hasEmptyPoints}
            emptyBody={emptyBody}
            summary={summary}
            onSettings={() => navigate('goals')}
            onConnect={() => navigate('healthIntegration')}
          />
          <ComparisonCard
            title={comparisonTitle}
            items={comparisonItems.map(([label, a, b, better]) => [String(label), String(a), String(b), Boolean(better)] as const)}
          />
          <InsightsCard
            insights={insights}
            loading={isCoachLoading && !coachInsightsData}
            error={isCoachError && !coachInsightsData}
            onRetry={() => {
              void refetchCoachInsights();
            }}
            onAsk={(q) => navigate('coach', { q })}
          />
          <AchievementsCard achievements={activeAchievements} />
          <ProgressLinks />
        </View>
      </Animated.ScrollView>
    </View>
  );
}
