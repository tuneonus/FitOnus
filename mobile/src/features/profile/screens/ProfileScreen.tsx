import React from 'react';
import { View, Text, RefreshControl, Pressable, StatusBar } from 'react-native';
import Animated from 'react-native-reanimated';
import { useQuery } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Bell,
  Brain,
  Camera,
  Dumbbell,
  Goal,
  HeartPulse,
  Images,
  Ruler,
  Scale,
  Settings,
  Target,
  TrendingUp,
  Trophy,
  User,
  Utensils,
  Watch,
  type LucideIcon,
} from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { useTabBarScroll } from '@/app/navigation/TabBarScroll';
import { workoutApi } from '@/features/workouts/api/workout-api';
import { getNotificationRuntime } from '@/features/notifications/services/notification-runtime';
import { GlassGradient, GlassHeader, GlassList, RoundIconButton, type GlassRow } from '@/shared/components/glass';
import { useSettingsStore } from '@/shared/stores/settingsStore';
import { formatWeight, formatHeight } from '@/shared/utils/unit-conversion';
import { WEARABLES_ENABLED } from '@/shared/constants/featureFlags';
import { useAuthStore } from '@/features/auth/stores/auth-store';
import { useProfileSetupStore } from '../../onboarding/store/profileSetupStore';
import { useGoalsStore } from '../../goals/store/goalsStore';
import { useMemoryStore } from '../../ai-memory/store/memoryStore';
import { useHealthStore } from '../../health-integration/store/healthStore';
import { fitnessGoals } from '../../onboarding/constants/options';
import { useProfile } from '../hooks/use-profile';
import { AvatarEditorSheet } from '../components/avatar-editor-sheet';
import { MemberAvatar } from '../components/member-avatar';
import { SubscriptionCard } from '../../subscription/components/SubscriptionCard';
import { useProfileStyles } from './profile.styles';


const refreshLists = () => {
  void useGoalsStore
    .getState()
    .fetchGoals({ force: true })
    .catch(() => {});
  void useMemoryStore
    .getState()
    .fetchMemories()
    .catch(() => {});
};

export function ProfileScreen() {
  const insets = useSafeAreaInsets();
  // Scrolling down slides the bottom tab bar away; scrolling up brings it back.
  const onTabBarScroll = useTabBarScroll();
  const { s, u, g: pal } = useProfileStyles();
  const { navigate } = useNavigation();
  const profile = useProfile();
  const { data: serverProfile } = profile;
  const user = useAuthStore((st) => st.user);
  const isAuthenticated = useAuthStore((st) => st.isAuthenticated);
  const workoutTotals = useQuery({
    queryKey: ['dashboard', 'profile-workout-count', user?.id],
    queryFn: () => workoutApi.getWorkoutSessions({ limit: 1 }),
    enabled: !!user?.id,
  });
  const unread = useQuery({
    queryKey: ['notifications', 'unread-count', user?.id],
    queryFn: () => getNotificationRuntime().inboxApi.unreadCount(),
    enabled: isAuthenticated,
    staleTime: 60_000,
  });
  React.useEffect(refreshLists, []);
  const [avatarSheetOpen, setAvatarSheetOpen] = React.useState(false);
  const setup = useProfileSetupStore();
  const activeGoals = useGoalsStore((st) => st.goals.filter((g) => g.status === 'active').length);
  const { connection, platform, watchConnected } = useHealthStore();
  const units = useSettingsStore((st) => st.units);

  const displayName = serverProfile?.name || user?.name || setup.name || 'User';
  const goalLabel = fitnessGoals.find((g) => g.value === setup.goal)?.label ?? 'Fitness';
  const initials =
    displayName
      .split(' ')
      .map((n: string) => n[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || 'U';
  const rawWeight = serverProfile?.currentWeightKg != null ? Number(serverProfile.currentWeightKg) : null;
  const rawHeight = serverProfile?.heightCm != null ? Number(serverProfile.heightCm) : null;
  const weight = formatWeight(rawWeight, units, { includeUnit: false });
  const weightUnit = rawWeight ? (units === 'imperial' ? 'lb' : 'kg') : '';
  const height = formatHeight(rawHeight, units, { includeUnit: false, compactImperial: true });
  const heightUnit = rawHeight ? (units === 'imperial' ? '' : 'cm') : '';
  const hasUnread = (unread.data ?? 0) > 0;
  const healthConnected = connection === 'connected';

  const preferences: GlassRow[] = [
    {
      key: 'personal',
      icon: User,
      color: pal.amber,
      tint: '#16335E',
      title: 'Personal Information',
      subtitle: 'Name, birthday, height, weight',
      onPress: () => navigate('personalInfo'),
    },
    {
      key: 'fitness',
      icon: Dumbbell,
      color: pal.blue,
      tint: '#16335E',
      title: 'Fitness & Workout Preferences',
      subtitle: `${setup.daysPerWeek} days · ${setup.durationMin} min · ${setup.place.charAt(0).toUpperCase()}${setup.place.slice(1)}`,
      onPress: () => navigate('fitnessPreferences'),
    },
    {
      key: 'nutrition',
      icon: Utensils,
      color: pal.green,
      tint: '#15402B',
      title: 'Nutrition Preferences',
      subtitle: `${setup.diet[0]?.toUpperCase() ?? ''}${setup.diet.slice(1)} · ${setup.cuisines.join(', ') || 'Any cuisine'}`,
      onPress: () => navigate('nutritionPreferences'),
    },
    {
      key: 'progress',
      icon: TrendingUp,
      color: pal.amber,
      tint: '#16335E',
      title: 'Progress',
      subtitle: 'Trends, goals and AI reports',
      onPress: () => navigate('progress'),
    },
    {
      key: 'goals',
      icon: Target,
      color: pal.purple,
      tint: '#2B1F57',
      title: 'Goals',
      badge: { text: `${activeGoals} active`, tone: 'neutral' },
      onPress: () => navigate('goals'),
    },
    {
      key: 'photos',
      icon: Images,
      color: '#5FD4E8',
      tint: '#123A44',
      title: 'Progress Photos',
      subtitle: 'Private · only you can see them',
      onPress: () => navigate('progressPhotos'),
    },
    {
      key: 'challenges',
      icon: Trophy,
      color: pal.amber,
      tint: '#16335E',
      title: 'Challenges & Badges',
      onPress: () => navigate('challenges'),
    },
  ];
  const integrations: GlassRow[] = [
    ...(WEARABLES_ENABLED
      ? [
          {
            key: 'health',
            icon: HeartPulse,
            color: '#FF7A8A',
            tint: '#4A1E2A',
            title: platform === 'ios' ? 'Apple Health' : 'Health Connect',
            badge: healthConnected
              ? { text: 'Connected', tone: 'good' as const }
              : { text: 'Not connected', tone: 'warn' as const },
            onPress: () => navigate('healthIntegration'),
          },
          {
            key: 'watch',
            icon: Watch,
            color: pal.blue,
            tint: '#16335E',
            title: 'Apple Watch',
            badge: { text: watchConnected ? 'Series 9' : 'Not paired', tone: 'neutral' as const },
            onPress: () => navigate('appleWatch'),
          },
        ]
      : []),
    {
      key: 'memory',
      icon: Brain,
      color: pal.purple,
      tint: '#2B1F57',
      title: 'AI Memory',
      badge: { text: 'On hold', tone: 'neutral' },
      onPress: () => navigate('aiMemory'),
    },
  ];

  const stats: { label: string; icon: LucideIcon; value: string; unit: string }[] = [
    { label: 'Weight', icon: Scale, value: weight, unit: weightUnit },
    { label: 'Height', icon: Ruler, value: height, unit: heightUnit },
    { label: 'Workouts', icon: Dumbbell, value: workoutTotals.data?.total != null ? String(workoutTotals.data.total) : '—', unit: '' },
  ];

  return (
    <View style={s.root}>
      <StatusBar barStyle={pal.statusBar} />
      <Animated.ScrollView
        onScroll={onTabBarScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[s.content, { paddingBottom: Math.max(insets.bottom, 12) + 96 }]}
        refreshControl={
          <RefreshControl
            refreshing={profile.isRefetching || workoutTotals.isRefetching}
            onRefresh={() => {
              void profile.refetch();
              void workoutTotals.refetch();
              void unread.refetch();
              refreshLists();
            }}
            tintColor={pal.orange}
            colors={[pal.orange]}
          />
        }
      >
        <GlassHeader
          title="Profile"
          subtitle="Manage your account and preferences"
          actions={
            <>
              <RoundIconButton
                icon={Bell}
                label={hasUnread ? 'Notifications, unread' : 'Notifications'}
                onPress={() => navigate('notifications')}
                dot={hasUnread}
              />
              <RoundIconButton icon={Settings} label="Settings" onPress={() => navigate('settings')} />
            </>
          }
        />

        <View style={s.sections}>
          <View style={s.identityCard}>
            <GlassGradient
              direction="diagonal"
              stops={[
                [0, pal.tint('#173A66'), 1],
                [0.35, pal.card, 1],
                [0.7, pal.card, 1],
                [1, pal.tint('#16335E'), 1],
              ]}
            />
            <View style={[s.ring, s.ringLarge]} pointerEvents="none" />
            <View style={[s.ring, s.ringSmall]} pointerEvents="none" />
            <View style={s.coverDot} pointerEvents="none" />
            <View style={s.identity}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Change your profile picture"
                onPress={() => setAvatarSheetOpen(true)}
                style={({ pressed }) => pressed && s.pressed}
              >
                <View style={s.avatar}>
                  <MemberAvatar size={u(86)} fallback={<Text style={s.initials}>{initials}</Text>} />
                </View>
                <View style={s.camera}>
                  <Camera size={u(14)} color={pal.onAccent} strokeWidth={2.2} />
                </View>
              </Pressable>
              <Text style={s.name} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                {displayName}
              </Text>
              {user?.email ? (
                <Text style={s.email} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
                  {user.email}
                </Text>
              ) : null}
              <View style={s.goalPill}>
                <Goal size={u(15)} color={pal.amber} strokeWidth={2.4} />
                <Text style={s.goalText}>{goalLabel}</Text>
              </View>
            </View>
          </View>

          <View style={s.stats}>
            <GlassGradient
              direction="diagonal"
              stops={[
                [0, pal.tint('#173A66'), 1],
                [0.35, pal.card, 1],
                [0.7, pal.card, 1],
                [1, pal.tint('#16335E'), 1],
              ]}
            />
            {stats.map(({ label, icon: Icon, value, unit }, i) => (
              <React.Fragment key={label}>
                {i > 0 ? <View style={s.statDivider} /> : null}
                <View style={s.stat} accessible accessibilityLabel={`${label} ${value} ${unit}`}>
                  <View style={s.statHead}>
                    <Icon size={u(17)} color={pal.amber} strokeWidth={2.1} />
                    <Text style={s.statLabel} numberOfLines={1}>
                      {label}
                    </Text>
                  </View>
                  <Text style={s.statValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                    {value}
                    {unit ? <Text style={s.statUnit}> {unit}</Text> : null}
                  </Text>
                </View>
              </React.Fragment>
            ))}
          </View>

          <SubscriptionCard />

          <GlassList rows={preferences} />
          <GlassList rows={integrations} />
        </View>
      </Animated.ScrollView>

      <AvatarEditorSheet open={avatarSheetOpen} onClose={() => setAvatarSheetOpen(false)} />
    </View>
  );
}
