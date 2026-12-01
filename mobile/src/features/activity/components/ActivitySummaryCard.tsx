import React from 'react';
import { View, Text } from 'react-native';
import { ChevronsUp, Dumbbell, Flame, Route, SportShoe, Timer } from 'lucide-react-native';
import { ProgressRing } from '@/shared/components/charts/ProgressRing';
import { CardSheen } from '@/shared/components/glass';
import { progressRatio } from '@/features/home/utils/home-overview';
import { useActivityStyles } from '../screens/activity.styles';

export type ActivityTotals = {
  steps: number | null;
  stepGoal: number;
  activeCalories: number | null;
  activeMinutes: number | null;
  workouts: number;
};

const show = (value: number | null) => (value === null ? '—' : value.toLocaleString());

/** Today's step ring with calories, minutes, distance and the floors / calories / workouts strip. */
export function ActivitySummaryCard({ totals }: { totals: ActivityTotals }) {
  const { s, u, g: p } = useActivityStyles();
  const ring = u(102);
  const metrics = [
    { label: 'Active calories', icon: Flame, value: show(totals.activeCalories), unit: 'kcal' },
    { label: 'Active minutes', icon: Timer, value: show(totals.activeMinutes), unit: 'min' },
    // Distance and floors are not tracked by the backend yet.
    { label: 'Distance', icon: Route, value: '—', unit: 'km' },
  ];
  const mini = [
    { label: 'Floors', icon: ChevronsUp, value: '—', unit: '' },
    { label: 'Active cal', icon: Flame, value: show(totals.activeCalories), unit: 'kcal' },
    { label: 'Workouts', icon: Dumbbell, value: String(totals.workouts), unit: '' },
  ];

  return (
    <View
      style={s.summary}
      accessible
      accessibilityLabel={`Steps ${show(totals.steps)} of ${totals.stepGoal.toLocaleString()}. Active calories ${show(totals.activeCalories)}. Active minutes ${show(totals.activeMinutes)}. Workouts ${totals.workouts}.`}
    >
      <CardSheen />
      <View style={s.summaryTop}>
        <ProgressRing
          size={ring}
          stroke={u(8)}
          value={progressRatio(totals.steps, totals.stepGoal)}
          color={p.amber}
          trackColor="rgba(160, 175, 200, 0.16)"
        >
          <View style={s.ringInner} />
          <View style={s.ringCenter}>
            <SportShoe size={u(13)} color={p.orange} fill={p.orange} />
            <Text style={s.ringValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} maxFontSizeMultiplier={1}>
              {show(totals.steps ?? 0)}
            </Text>
            <Text style={s.ringLabel} numberOfLines={1} maxFontSizeMultiplier={1}>
              Steps
            </Text>
            <Text style={s.ringGoal} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} maxFontSizeMultiplier={1}>
              of {totals.stepGoal.toLocaleString()}
            </Text>
          </View>
        </ProgressRing>
        <View style={s.metrics}>
          {metrics.map(({ label, icon: Icon, value, unit }, i) => (
            <View key={label}>
              {i > 0 ? <View style={s.metricDivider} /> : null}
              <View style={s.metric}>
                <Icon size={u(17)} color={p.orange} strokeWidth={2} />
                <Text style={s.metricLabel} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                  {label}
                </Text>
                <Text style={s.metricValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                  {value} <Text style={s.metricUnit}>{unit}</Text>
                </Text>
              </View>
            </View>
          ))}
        </View>
      </View>
      <View style={s.statsDivider} />
      <View style={s.miniStats}>
          {mini.map(({ label, icon: Icon, value, unit }, i) => (
            <React.Fragment key={label}>
              {i > 0 ? <View style={s.miniDivider} /> : null}
              <View style={s.miniStat}>
                <Icon size={u(17)} color={p.orange} strokeWidth={2.2} />
                <View style={s.flex}>
                  <Text style={s.miniLabel} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                    {label}
                  </Text>
                  <Text style={s.miniValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                    {value}
                    {unit ? <Text style={s.miniUnit}> {unit}</Text> : null}
                  </Text>
                </View>
              </View>
            </React.Fragment>
          ))}
      </View>
    </View>
  );
}
