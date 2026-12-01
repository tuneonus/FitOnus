import React from 'react';
import { View, Text } from 'react-native';
import { ChartNoAxesColumn } from 'lucide-react-native';
import { CardSheen, GlassGradient } from '@/shared/components/glass';
import { WEARABLES_ENABLED } from '@/shared/constants/featureFlags';
import { useActivityStyles } from '../screens/activity.styles';

const HOURS = ['6 AM', '9 AM', '12 PM', '3 PM', '6 PM', '9 PM'];
const GHOST_BARS = 7;

/**
 * Hourly steps. The backend does not provide hourly telemetry yet, so this shows the empty chart
 * frame with an explanation; `values` (one per bar) switches it to real bars when available.
 */
export function StepsByHour({ values = [] }: { values?: number[] }) {
  const { s, u, g: p } = useActivityStyles();
  const max = Math.max(0, ...values);
  const hasData = max > 0;
  const bars = hasData ? values : Array.from({ length: GHOST_BARS }, () => 0);

  return (
    <View style={s.hourly}>
      <CardSheen />
      <View style={s.hourlyRow}>
        <View style={s.flex}>
          <Text accessibilityRole="header" style={s.cardTitle}>
            Steps by hour
          </Text>
          <View style={s.chart} accessible={false}>
            <View style={s.bars}>
              {bars.map((value, i) => (
                <View
                  key={i}
                  style={[
                    s.bar,
                    hasData
                      ? { height: Math.max(u(2), (value / max) * u(34)), backgroundColor: p.amber }
                      : { height: u(34), backgroundColor: p.glassWhite(0.07) },
                  ]}
                />
              ))}
            </View>
            <View style={s.axis} />
            <View style={s.axisLabels}>
              {(hasData ? HOURS : HOURS.filter((_, i) => i % 2 === 0)).map((label) => (
                <Text key={label} style={s.axisLabel}>
                  {label}
                </Text>
              ))}
            </View>
          </View>
        </View>
        {hasData ? null : (
          <View
            style={s.callout}
            accessible
            accessibilityLabel="No activity data yet. Start moving to see your hourly activity."
          >
            <GlassGradient
              direction="right"
              stops={[
                [0, p.tint('#173A66'), 0.9],
                [1, p.tint('#16233A'), 0.75],
              ]}
            />
            <ChartNoAxesColumn size={u(16)} color={p.amber} strokeWidth={2.6} />
            <View style={s.flex}>
              <Text style={s.calloutTitle}>No activity data yet</Text>
              <Text style={s.calloutBody}>
                {WEARABLES_ENABLED
                  ? 'Connect a wearable to see your hourly activity.'
                  : 'Start moving to see your hourly activity.'}
              </Text>
            </View>
          </View>
        )}
      </View>
    </View>
  );
}
