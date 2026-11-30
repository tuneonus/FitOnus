import React from 'react';
import { ScrollView } from 'react-native';
import {
  BicepsFlexed,
  Droplet,
  Dumbbell,
  Flame,
  Footprints,
  HeartPulse,
  Moon,
  Scale,
  type LucideIcon,
} from 'lucide-react-native';
import { GlassChip, GlassHeader, GlassSegmented } from '@/shared/components/glass';
import type { TimeRange } from '@/shared/types/health';
import { type MetricKey, progressMetrics } from '../constants/progress-metrics';
import { SLEEP_RECOVERY_ENABLED } from '@/shared/constants/featureFlags';
import { useProgressStyles } from '../screens/progress.styles';

/** Sleep and recovery have no data source while their feature is off. */
const visibleMetrics = (Object.keys(progressMetrics) as MetricKey[]).filter(
  (key) => SLEEP_RECOVERY_ENABLED || (key !== 'sleep' && key !== 'recovery'),
);

export const METRIC_ICONS: Record<MetricKey, LucideIcon> = {
  weight: Scale,
  calories: Flame,
  sleep: Moon,
  protein: BicepsFlexed,
  workouts: Dumbbell,
  recovery: HeartPulse,
  steps: Footprints,
  water: Droplet,
};

const RANGES: (readonly [TimeRange, string])[] = [
  ['D', 'Daily'],
  ['W', 'Weekly'],
  ['M', 'Monthly'],
  ['Y', 'Yearly'],
];

export function ProgressHero() {
  return (
    <GlassHeader
      title="Progress"
      subtitle="Trends, goals and AI reports"
      photo={{
        source: require('../../../../assets/images/progress-hero.jpg'),
        width: '62%',
        contentPosition: 'right',
      }}
    />
  );
}

export function RangeSwitch({ value, onChange }: { value: TimeRange; onChange: (r: TimeRange) => void }) {
  return <GlassSegmented label="Time range" options={RANGES} value={value} onChange={onChange} />;
}

export function MetricChips({ value, onChange }: { value: MetricKey; onChange: (m: MetricKey) => void }) {
  const { s } = useProgressStyles();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.chipsBleed} contentContainerStyle={s.chips}>
      {visibleMetrics.map((key) => (
        <GlassChip
          key={key}
          label={progressMetrics[key].label}
          icon={METRIC_ICONS[key]}
          selected={key === value}
          onPress={() => onChange(key)}
        />
      ))}
    </ScrollView>
  );
}
