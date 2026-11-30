import React from 'react';
import { View, Text, Pressable } from 'react-native';
import { ChevronRight, Droplet, Footprints, Moon } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import type { DailySummary } from '@/features/dashboard/api/dashboard-repository';
import { useHomeStyles } from '../screens/home.styles';
import { type HomeNutrition, progressRatio } from '../utils/home-overview';
import { CardSheen, GlassBar } from '@/shared/components/glass';
import { SLEEP_RECOVERY_ENABLED } from '@/shared/constants/featureFlags';

/** Default daily step target shown until a personal step goal exists. */
const STEP_GOAL = 8000;

const litres = (ml: number) => (ml / 1000).toFixed(1);

export function DailyStats({
  summary,
  overview,
  onOpenHydration,
}: {
  summary: DailySummary | undefined;
  overview: HomeNutrition;
  onOpenHydration: () => void;
}) {
  const { navigate, switchTab } = useNavigation();
  const { s: styles, u, g } = useHomeStyles();
  const steps = summary?.steps ?? null;
  const water = overview.waterMl;
  const waterGoal = overview.goals.waterMl;
  const sleep = summary?.sleepDuration ?? null;

  return (
    <View style={styles.stats}>
      <Tile
        title="Activity"
        icon={<Footprints size={u(15)} color={g.amber} />}
        onPress={() => switchTab('activity')}
      >
        <Text style={styles.statValue}>{steps === null ? '0' : steps.toLocaleString()}</Text>
        <Text style={styles.statUnit}>steps</Text>
        <GlassBar value={progressRatio(steps, STEP_GOAL)} color={g.amber} style={styles.statBar} />
        <Text style={styles.statCaption}>of {STEP_GOAL.toLocaleString()}</Text>
      </Tile>
      <Tile
        title="Hydration"
        icon={<Droplet size={u(15)} color={g.blue} fill={g.blue} />}
        onPress={onOpenHydration}
      >
        <Text style={styles.statValue}>{litres(water ?? 0)} L</Text>
        <Text style={styles.statUnit}>{waterGoal === null ? 'No goal set' : `of ${litres(waterGoal)} L`}</Text>
        <GlassBar value={progressRatio(water, waterGoal)} color={g.blue} style={styles.statBar} />
      </Tile>
      {SLEEP_RECOVERY_ENABLED && (
        <Tile
          title="Sleep"
          icon={<Moon size={u(15)} color={g.purple} fill={g.purple} />}
          onPress={() => navigate('sleep')}
        >
          <Text style={styles.statValue}>{sleep ?? '—'}</Text>
          <Text style={styles.sleepCaption}>{sleep ? 'Last night' : 'No data yet'}</Text>
        </Tile>
      )}
    </View>
  );
}

function Tile({
  title,
  icon,
  onPress,
  children,
}: {
  title: string;
  icon: React.ReactNode;
  onPress: () => void;
  children: React.ReactNode;
}) {
  const { s: styles, u, g } = useHomeStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title} details`}
      onPress={onPress}
      style={({ pressed }) => [styles.stat, pressed && styles.pressed]}
    >
      <CardSheen />
      <View style={styles.statHeader}>
        {icon}
        <Text style={styles.statTitle} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
          {title}
        </Text>
        <ChevronRight size={u(11)} color={g.ink} strokeWidth={2.4} />
      </View>
      {children}
    </Pressable>
  );
}
