/**
 * Tab stacks. The bottom bar shows Home, Activity, Train, AI Coach and Profile; `progress` keeps its own tab stack
 * (notification and deep-link destinations) and is reached from Profile without a bar slot.
 */
export type TabKey = 'home' | 'activity' | 'train' | 'coach' | 'progress' | 'profile';

export type RouteName =
  // auth
  | 'splash'
  | 'welcome'
  | 'login'
  | 'signup'
  | 'forgotPassword'
  | 'resetPassword'
  | 'authSuccess'
  | 'authError'
  | 'onboarding'
  // tabs
  | 'home'
  | 'activity'
  | 'coach'
  | 'progress'
  | 'profile'
  // ai coach
  | 'coachHistory'
  | 'coachConversation'
  | 'voiceCoach'
  | 'aiMemory'
  // workouts
  | 'workouts'
  | 'workoutGenerator'
  | 'workoutPlan'
  | 'exerciseLibrary'
  | 'exerciseDetail'
  | 'activeWorkout'
  | 'workoutComplete'
  | 'workoutHistory'
  | 'workoutHistoryDetail'
  | 'personalRecords'
  | 'workoutAnalytics'
  // nutrition
  | 'nutrition'
  | 'foodSearch'
  | 'foodDetail'
  | 'barcodeScanner'
  | 'mealPhoto'
  | 'mealAnalysis'
  | 'mealDiary'
  | 'nutritionAnalytics'
  | 'voiceMealEntry'
  // body & health
  | 'weight'
  | 'measurements'
  | 'sleep'
  | 'recovery'
  | 'activityDetail'
  // analytics
  | 'reports'
  | 'weeklyReport'
  | 'monthlyReport'
  | 'goals'
  | 'goalCreate'
  | 'goalDetail'
  | 'challenges'
  | 'badges'
  // system
  | 'notifications'
  | 'notificationPreferences'
  | 'healthIntegration'
  | 'appleWatch'
  | 'wearOs'
  | 'settings'
  | 'personalInfo'
  | 'fitnessPreferences'
  | 'nutritionPreferences'
  | 'appearance'
  | 'language'
  | 'privacy'
  | 'account'
  | 'changePassword'
  // monetization
  | 'plans'
  | 'aiUsage'
  | 'aiLimitReached'
  | 'subscription'
  | 'billingHistory'
  | 'accessRequests'
  | 'subscriptionExpired'
  // progress photos (private)
  | 'progressPhotos'
  | 'progressPhoto'
  | 'photoComparison';

export type RouteParams = Record<string, string>;

export type Route = {
  key: string;
  name: RouteName;
  params?: RouteParams;
};

export const tabRoots: Record<TabKey, RouteName> = {
  home: 'home',
  activity: 'activity',
  train: 'workouts',
  coach: 'coach',
  progress: 'progress',
  profile: 'profile',
};

export function tabForRoute(name: RouteName): TabKey | null {
  const entry = (Object.keys(tabRoots) as TabKey[]).find((tab) => tabRoots[tab] === name);
  return entry ?? null;
}
