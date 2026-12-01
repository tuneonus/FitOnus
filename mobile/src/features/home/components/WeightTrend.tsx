import React, { useEffect } from 'react';
import { View, Text, Pressable } from 'react-native';
import { ChevronRight, Plus, Scale } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { useProfile } from '@/features/profile/hooks/use-profile';
import { useWeightStore } from '@/features/weight-tracking/store/weightStore';
import { Sparkline } from '@/shared/components/charts/Sparkline';
import { CardSheen, GlassBar } from '@/shared/components/glass';
import { useSettingsStore } from '@/shared/stores/settingsStore';
import { kgToLb } from '@/shared/utils/unit-conversion';
import { useHomeStyles } from '../screens/home.styles';
import { weightTrend } from '../utils/home-trends';

/** Latest weight, change since the start, a short sparkline and progress toward the goal weight. */
export function WeightTrend() {
  const { navigate } = useNavigation();
  const { s: styles, u, g } = useHomeStyles();
  const imperial = useSettingsStore((s) => s.units) === 'imperial';
  const entries = useWeightStore((s) => s.entries);
  const summary = useWeightStore((s) => s.summary);
  const { data: profile } = useProfile();

  // The weight store is otherwise filled when the Weight screen opens; read the cache, then the server, once here.
  useEffect(() => {
    const store = useWeightStore.getState();
    if (store.entries.length === 0 && !store.isLoading) void store.fetchWeightHistory();
  }, []);

  const trend = weightTrend({
    entries,
    currentKg: summary?.currentWeightKg,
    startingKg: summary?.startingWeightKg,
    goalKg: summary?.targetWeightKg ?? profile?.targetWeightKg,
  });
  const unit = imperial ? 'lb' : 'kg';
  const show = (value: number) => (imperial ? (kgToLb(value) ?? value) : value).toFixed(1);
  const change =
    trend.changeKg === null
      ? null
      : trend.changeKg === 0
        ? 'No change since start'
        : `${trend.changeKg > 0 ? '+' : '−'}${show(Math.abs(trend.changeKg))} ${unit} since start`;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        trend.currentKg === null
          ? 'Weight: no weigh-ins yet. Log your weight'
          : `Weight ${show(trend.currentKg)} ${unit}. Open weight`
      }
      onPress={() => navigate('weight')}
      style={({ pressed }) => [styles.trendCard, pressed && styles.pressed]}
    >
      <CardSheen />
      <View style={styles.cardHeader}>
        <Scale size={u(17)} color={g.fg(g.purple)} strokeWidth={2.2} />
        <Text style={styles.cardTitle}>Weight</Text>
        <View style={styles.link}>
          {trend.currentKg === null ? (
            <Plus size={u(12)} color={g.muted} strokeWidth={2.4} />
          ) : null}
          <Text style={styles.linkText}>{trend.currentKg === null ? 'Log' : 'Trend'}</Text>
          <ChevronRight size={u(12)} color={g.muted} strokeWidth={2.4} />
        </View>
      </View>

      {trend.currentKg === null ? (
        <Text style={styles.trendNote}>
          No weigh-ins yet. Log your weight to see your trend here.
        </Text>
      ) : (
        <>
          <View style={styles.trendBody}>
            <View style={styles.trendLead}>
              <Text style={styles.trendValue}>
                {show(trend.currentKg)}
                <Text style={styles.trendValueSoft}> {unit}</Text>
              </Text>
              {change ? <Text style={styles.trendCaption}>{change}</Text> : null}
            </View>
            {trend.series.length > 1 ? (
              <View style={styles.weightChart}>
                <Sparkline
                  values={trend.series}
                  width={u(120)}
                  height={u(36)}
                  color={g.fg(g.purple)}
                />
              </View>
            ) : null}
          </View>
          {trend.goalKg !== null && trend.toGoalKg !== null ? (
            <>
              {trend.goalProgress !== null ? (
                <GlassBar value={trend.goalProgress} color={g.purple} style={styles.weightBar} />
              ) : null}
              <View style={styles.weightGoalRow}>
                <Text style={styles.trendCaption}>
                  Goal {show(trend.goalKg)} {unit}
                </Text>
                <Text style={styles.trendCaption}>
                  {trend.toGoalKg === 0 ? 'Goal reached' : `${show(trend.toGoalKg)} ${unit} to go`}
                </Text>
              </View>
            </>
          ) : null}
        </>
      )}
    </Pressable>
  );
}
