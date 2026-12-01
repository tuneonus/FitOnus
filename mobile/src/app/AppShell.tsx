import React, { useEffect, useState } from 'react';
import { View, StyleSheet, StatusBar, Keyboard, Platform, AppState } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useNavigation } from './navigation/NavigationContext';
import {
  TabBarScrollContext,
  TAB_BAR_SETTLE_EASING,
  useTabBarMotionState,
} from './navigation/TabBarScroll';
import { TAB_BAR_SETTLE_DURATION } from './navigation/tabBarScrollMotion';
import { heroStatusRoutes } from './routes/screenRegistry';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomNav, bottomNavHideDistance } from '@/shared/components/common/BottomNav';
import { ToastHost } from '@/shared/components/common/ToastHost';
import { MaintenanceModal } from '@/shared/components/common/MaintenanceModal';
import { ForceUpdateModal } from '@/shared/components/common/ForceUpdateModal';
import { NotificationBridge } from '@/features/notifications/components/NotificationBridge';
import { NotificationPermissionPrompt } from '@/features/notifications/components/NotificationPermissionPrompt';
import { AllowanceUpgradeHost } from '@/features/subscription/components/AllowanceUpgradeHost';
import { BillingIdentityHost } from '@/features/subscription/billing/BillingIdentityHost';
import { useRemoteConfigStore } from '@/features/app-config/store/remoteConfigStore';
import { useTheme } from '@/hooks/use-theme';
import { notificationService } from '@/services/notificationService';
import { bindAuthToSettings, useSettingsStore } from '@/shared/stores/settingsStore';
import { useNutritionStore } from '@/features/nutrition/store/nutritionStore';
import { useWeightStore } from '@/features/weight-tracking/store/weightStore';
import { useWorkoutStore } from '@/features/workouts/store/workoutStore';
import { useGoalsStore } from '@/features/goals/store/goalsStore';
import { useProgressStore } from '@/features/analytics/store/progressStore';
import { useAdvancedAnalyticsStore } from '@/features/analytics/store/advancedAnalyticsStore';
import { useMemoryStore } from '@/features/ai-memory/store/memoryStore';
import { refreshFitnessQueries } from '@/services/fitness-refresh';
import { useAuthStore } from '@/features/auth/stores/auth-store';
import { useCoachWarmUp } from '@/features/ai-coach/hooks/useCoachWarmUp';

/**
 * App chrome around the native navigators: the floating tab bar, toasts and app-wide hosts. Back handling,
 * transitions and gestures belong to the native stack (see navigation/screenTransitions.ts).
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const { route, isTabRoot, reset } = useNavigation();
  const { colors, isDark } = useTheme();
  const reducedMotion = useReducedMotion();
  const [isKeyboardVisible, setIsKeyboardVisible] = useState(false);
  const initConfig = useRemoteConfigStore((s) => s.init);

  useEffect(() => {
    return initConfig();
  }, [initConfig]);

  // Wake the AI Coach backend early (it sleeps when idle) so the first Coach message does not fail.
  useCoachWarmUp();

  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const isAuthLoading = useAuthStore((state) => state.isLoading);
  useEffect(() => {
    const publicRoutes = [
      'splash',
      'welcome',
      'login',
      'signup',
      'forgotPassword',
      'resetPassword',
      'authSuccess',
      'authError',
    ];
    if (!isAuthenticated && !isAuthLoading && !publicRoutes.includes(route.name)) reset('welcome');
  }, [isAuthenticated, isAuthLoading, route.name, reset]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' || !useAuthStore.getState().isAuthenticated) return;
      refreshFitnessQueries();
      const jobs: Promise<unknown>[] = [];
      if (route.name === 'nutrition')
        jobs.push(useNutritionStore.getState().fetchDailyNutrition(undefined, true));
      if (route.name === 'weight')
        jobs.push(useWeightStore.getState().fetchWeightHistory(undefined, true));
      if (route.name === 'measurements')
        jobs.push(useWeightStore.getState().fetchMeasurements(true));
      if (route.name === 'workouts')
        jobs.push(
          useWorkoutStore.getState().loadHistoryFromBackend(),
          useWorkoutStore.getState().loadExercises(),
        );
      if (['goals', 'goalDetail', 'profile'].includes(route.name))
        jobs.push(
          useGoalsStore.getState().fetchGoals({ force: true }),
          useGoalsStore.getState().fetchHabits(),
        );
      if (route.name === 'progress') jobs.push(useProgressStore.getState().refreshAll());
      if (route.name === 'workoutAnalytics')
        jobs.push(useAdvancedAnalyticsStore.getState().fetchWorkouts('30d', true));
      if (route.name === 'aiMemory') jobs.push(useMemoryStore.getState().fetchMemories());
      void Promise.allSettled(jobs);
    });
    return () => subscription.remove();
  }, [route.name]);

  // Initialize notifications, sync auth lifecycle, and reconcile on app active state
  useEffect(() => {
    void notificationService.initializeNotifications();

    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void notificationService.reconcileNotificationSchedules();
      }
    });

    const unbindAuth = bindAuthToSettings(useAuthStore);
    const currentUser = useAuthStore.getState().user;
    if (currentUser?.id) {
      void useSettingsStore.getState().hydrateForUser(currentUser.id);
    }

    return () => {
      sub.remove();
      unbindAuth();
    };
  }, []);

  // Track keyboard visibility to avoid overlap on Android & iOS
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const showSub = Keyboard.addListener(showEvent, () => setIsKeyboardVisible(true));
    const hideSub = Keyboard.addListener(hideEvent, () => setIsKeyboardVisible(false));

    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const isHero = heroStatusRoutes.includes(route.name);
  const isTabScreen =
    isTabRoot ||
    ['home', 'activity', 'workouts', 'coach', 'progress', 'profile'].includes(route.name);
  const showBottomNav = isTabScreen && !isKeyboardVisible;

  // Smooth BottomNav transitions on keyboard open/close or route change
  const navTranslateY = useSharedValue(showBottomNav ? 0 : 90);
  const navOpacity = useSharedValue(showBottomNav ? 1 : 0);
  const navEnabled = useSharedValue(showBottomNav);

  useEffect(() => {
    navEnabled.set(showBottomNav);
    navTranslateY.set(
      withTiming(showBottomNav ? 0 : 90, {
        duration: reducedMotion ? 0 : 180,
        easing: Easing.bezier(0.4, 0, 0.2, 1),
      }),
    );
    navOpacity.set(
      withTiming(showBottomNav ? 1 : 0, {
        duration: reducedMotion ? 0 : 160,
      }),
    );
  }, [showBottomNav, reducedMotion, navTranslateY, navOpacity, navEnabled]);

  // Scroll-driven hide/show (TuneStack behaviour): tab-root screens drive `hidden` through useTabBarScroll.
  const tabBarMotion = useTabBarMotionState();
  const { hidden: scrollHidden, travelDistance } = tabBarMotion;
  const { bottom: bottomInset } = useSafeAreaInsets();

  // The bar is absolutely positioned inside its wrapper, so the wrapper cannot be measured; derive the distance.
  useEffect(() => {
    travelDistance.set(bottomNavHideDistance(bottomInset));
  }, [bottomInset, travelDistance]);

  // Every navigation starts with the bar shown.
  useEffect(() => {
    scrollHidden.set(
      withTiming(0, {
        duration: reducedMotion ? 0 : TAB_BAR_SETTLE_DURATION,
        easing: TAB_BAR_SETTLE_EASING,
      }),
    );
  }, [route.key, reducedMotion, scrollHidden]);

  const navAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: navTranslateY.value + scrollHidden.value * travelDistance.value }],
    opacity: navOpacity.value,
    // Decided on the UI thread so hiding never re-renders the screen; a hidden bar cannot be tapped.
    pointerEvents: navEnabled.value && scrollHidden.value < 0.99 ? 'auto' : 'none',
  }));

  return (
    <TabBarScrollContext.Provider value={tabBarMotion}>
      <View style={[styles.root, { backgroundColor: colors.bg }]}>
        <StatusBar barStyle={isHero || isDark ? 'light-content' : 'dark-content'} />
        <View style={styles.navigator}>{children}</View>
        <Animated.View style={[styles.bottomNavContainer, navAnimatedStyle]}>
          <BottomNav />
        </Animated.View>
        <ToastHost raised={showBottomNav} />
        <MaintenanceModal />
        <ForceUpdateModal />
        <NotificationBridge />
        <NotificationPermissionPrompt />
        <AllowanceUpgradeHost />
        <BillingIdentityHost />
      </View>
    </TabBarScrollContext.Provider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    position: 'relative',
  },
  screenContainer: {
    flex: 1,
  },
  navigator: {
    flex: 1,
  },
  bottomNavContainer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 50,
  },
});
