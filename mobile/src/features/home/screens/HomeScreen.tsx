import React from 'react';
import { View, RefreshControl, StatusBar } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { useTabBarScroll } from '@/app/navigation/TabBarScroll';
import { StatusBanner } from '@/shared/components/ui/StatusBanner';
import { useHealthStore } from '@/features/health-integration/store/healthStore';
import { useNutritionStore } from '@/features/nutrition/store/nutritionStore';
import { HomeHero } from '../components/HomeHero';
import { TodayProgress } from '../components/TodayProgress';
import { QuickActions } from '../components/QuickActions';
import { TodayWorkout } from '../components/TodayWorkout';
import { DailyStats } from '../components/DailyStats';
import { CoachEntry } from '../components/CoachEntry';
import { ProfileCompletionCard } from '../components/ProfileCompletionCard';
import { ThisWeek } from '../components/ThisWeek';
import { WeightTrend } from '../components/WeightTrend';
import { RecentActivity } from '../components/RecentActivity';
import { useWeightStore } from '@/features/weight-tracking/store/weightStore';
import { useWorkoutStore } from '@/features/workouts/store/workoutStore';
import { HomeSkeleton } from '../components/HomeSkeleton';
import { useHomeOverview } from '../hooks/use-home-overview';
import { localDateKey } from '../utils/home-overview';
import { useHomeStyles } from './home.styles';

export function HomeScreen() {
  const insets = useSafeAreaInsets();
  // Scrolling down slides the bottom tab bar away; scrolling up brings it back.
  const onTabBarScroll = useTabBarScroll();
  const { s: styles, g } = useHomeStyles();
  const { navigate } = useNavigation();
  const offline = useHealthStore((s) => s.status === 'offline');
  const { date, overview, dashboard, isLoading, isRefreshing, isError, pendingSyncCount, refresh } =
    useHomeOverview();

  const openToday = (destination: 'nutrition' | 'foodSearch') => {
    // A deliberate logging action opens today; viewing Home leaves historical diary state alone.
    const store = useNutritionStore.getState();
    if (store.selectedDate !== date) store.setSelectedDate(date);
    navigate(destination);
  };
  const summary =
    dashboard.data && localDateKey(new Date(dashboard.dataUpdatedAt)) === date
      ? dashboard.data.summary
      : undefined;

  return (
    <View style={styles.root}>
      <StatusBar barStyle={g.statusBar} />
      <Animated.ScrollView
        onScroll={onTabBarScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.content,
          // Clears the floating tab bar, matching Screen's tab-root padding.
          { paddingBottom: Math.max(insets.bottom, 12) + 96 },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => {
              void refresh();
              // The week and weight cards read these stores; pull-to-refresh updates them with the rest of Home.
              void useWorkoutStore.getState().loadHistoryFromBackend();
              void useWeightStore.getState().fetchWeightHistory(undefined, true);
            }}
            tintColor={g.orange}
            colors={[g.orange]}
          />
        }
      >
        <HomeHero />
        <View style={styles.sections}>
          {offline || isError ? (
            <StatusBanner
              tone={offline ? 'offline' : 'error'}
              title={offline ? 'You’re offline' : 'Couldn’t refresh nutrition'}
              body={
                overview.available
                  ? 'Showing saved data. New logs will sync when connected.'
                  : 'Your latest totals aren’t available. You can still log a meal.'
              }
              actionLabel="Retry"
              onAction={() => {
                void refresh();
              }}
            />
          ) : pendingSyncCount > 0 ? (
            <StatusBanner
              tone="offline"
              title="Logs saved on this device"
              body={`${pendingSyncCount} ${pendingSyncCount === 1 ? 'entry is' : 'entries are'} waiting to sync.`}
            />
          ) : null}
          <TodayWorkout />
          {isLoading ? (
            <HomeSkeleton />
          ) : (
            <TodayProgress overview={overview} onOpen={() => openToday('nutrition')} />
          )}
          <QuickActions
            onLogMeal={() => openToday('foodSearch')}
            onLogWater={() => openToday('nutrition')}
          />
          <ProfileCompletionCard />
          <DailyStats
            summary={summary}
            overview={overview}
            onOpenHydration={() => openToday('nutrition')}
          />
          <ThisWeek date={date} />
          <WeightTrend />
          <RecentActivity items={dashboard.data?.recentActivity} />
          <CoachEntry />
        </View>
      </Animated.ScrollView>
    </View>
  );
}
