import React, { useState } from 'react';
import { View, Text, RefreshControl, StatusBar } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery } from '@tanstack/react-query';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { useTabBarScroll } from '@/app/navigation/TabBarScroll';
import { StatusBanner } from '@/shared/components/ui/StatusBanner';
import { BarChart } from '@/shared/components/charts/BarChart';
import { useHealthStore } from '@/features/health-integration/store/healthStore';
import { useWorkoutStore } from '@/features/workouts/store/workoutStore';
import { useHomeOverview } from '@/features/home/hooks/use-home-overview';
import { localDateKey } from '@/features/home/utils/home-overview';
import { CardSheen, GlassSegmented } from '@/shared/components/glass';
import { progressApi } from '@/features/progress/api/progress-api';
import { useAuthStore } from '@/features/auth/stores/auth-store';
import { ActivityHero } from '../components/ActivityHero';
import { ActivitySummaryCard } from '../components/ActivitySummaryCard';
import { StepsByHour } from '../components/StepsByHour';
import { ActivityTypeTiles } from '../components/ActivityTypeTiles';
import { ActivityLinks } from '../components/ActivityLinks';
import { useActivityStyles } from './activity.styles';

/** Default daily step target until the analytics API returns a personal goal. */
const DEFAULT_STEP_GOAL = 8000;

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

export function ActivityScreen() {
  const insets = useSafeAreaInsets();
  // Scrolling down slides the bottom tab bar away; scrolling up brings it back.
  const onTabBarScroll = useTabBarScroll();
  const { s, g: p } = useActivityStyles();
  const { navigate } = useNavigation();
  const status = useHealthStore((st) => st.status);
  const plannedSession = useWorkoutStore((st) => st.plannedSession);
  const history = useWorkoutStore((st) => st.history);
  const { date, dashboard, isRefreshing, refresh } = useHomeOverview();
  const userId = useAuthStore((st) => st.user?.id);
  const stepHistory = useQuery({
    queryKey: ['dashboard', 'steps-week', userId],
    queryFn: () =>
      progressApi.getAnalytics({
        metric: 'steps',
        range: 'W',
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
    enabled: !!userId,
  });
  const [view, setView] = useState<'today' | 'week'>('today');

  const summary = dashboard.data?.summary;
  const weeklyActivity = stepHistory.data?.points ?? [];
  const workoutsToday = history.filter((log) => localDateKey(new Date(log.date)) === date).length;
  const lastWeight = summary?.weight ?? null;

  const workoutLine = plannedSession
    ? `Today: ${plannedSession.title}${plannedSession.intensity ? ` · ${capitalize(plannedSession.intensity)}` : ''}`
    : 'No session planned';
  const recovery =
    summary?.recoveryScore != null
      ? `${summary.recoveryScore} · Synced`
      : 'Track your recovery and readiness';
  const sleep = summary?.sleepDuration
    ? `${summary.sleepDuration}${summary.sleepScore != null ? ` · Score ${summary.sleepScore}` : ''}`
    : 'No data';
  const weight =
    lastWeight != null ? `${lastWeight.toFixed(1)} kg · Logged` : 'Log your weight and body measurements';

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
            refreshing={isRefreshing || stepHistory.isRefetching}
            onRefresh={() => {
              void refresh();
              void stepHistory.refetch();
            }}
            tintColor={p.orange}
            colors={[p.orange]}
          />
        }
      >
        <ActivityHero onCalendar={() => navigate('activityDetail', { type: 'steps' })} />
        <View style={s.sections}>
          {dashboard.isError || stepHistory.isError ? (
            <StatusBanner
              tone="error"
              title="Couldn’t refresh activity"
              body="Pull to try again. Previously loaded values may be out of date."
            />
          ) : null}
          {status === 'offline' ? (
            <StatusBanner
              tone="offline"
              title="Offline"
              body="Showing the last available activity. Pull to refresh when connected."
            />
          ) : null}

          <GlassSegmented
            label="Activity range"
            options={[
              ['today', 'Today'],
              ['week', 'This Week'],
            ]}
            value={view}
            onChange={setView}
          />

          {view === 'today' ? (
            <>
              <ActivitySummaryCard
                totals={{
                  steps: summary?.steps ?? null,
                  stepGoal: stepHistory.data?.goal ?? DEFAULT_STEP_GOAL,
                  activeCalories: summary ? summary.caloriesBurned : null,
                  activeMinutes: summary ? summary.activeMinutes : null,
                  workouts: workoutsToday,
                }}
              />
              <StepsByHour />
            </>
          ) : (
            <View style={s.hourly}>
              <CardSheen />
              <Text style={s.cardTitle}>Steps this week</Text>
              {weeklyActivity.length > 0 ? (
                <>
                  <Text style={s.weekTotal}>
                    {weeklyActivity.reduce((sum, point) => sum + point.value, 0).toLocaleString()}
                  </Text>
                  <View style={s.chart}>
                    <BarChart
                      data={weeklyActivity}
                      goal={stepHistory.data?.goal}
                      barColor={p.amber}
                      height={120}
                    />
                  </View>
                </>
              ) : (
                <Text style={s.emptyText}>No step history available yet.</Text>
              )}
            </View>
          )}

          <ActivityTypeTiles />
          <ActivityLinks workoutLine={workoutLine} recovery={recovery} sleep={sleep} weight={weight} />
        </View>
      </Animated.ScrollView>
    </View>
  );
}
