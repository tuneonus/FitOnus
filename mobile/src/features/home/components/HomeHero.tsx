import React from 'react';
import { View, Text, Pressable } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Bell,
  CheckCircle2,
  ChevronRight,
  Dumbbell,
  Flame,
  Sparkles,
  Timer,
  type LucideIcon,
} from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { useAuthStore } from '@/features/auth/stores/auth-store';
import { useProfile } from '@/features/profile/hooks/use-profile';
import { MemberAvatar } from '@/features/profile/components/member-avatar';
import { getNotificationRuntime } from '@/features/notifications/services/notification-runtime';
import { useWorkoutStore } from '@/features/workouts/store/workoutStore';
import { useHomeStyles } from '../screens/home.styles';
import { homeDailyLine, workoutStreakDays, type HomeDailyLine } from '../utils/daily-line';
import { BrandMark, RoundIconButton } from '@/shared/components/glass';

/** Icon, accent and dark tile tint for each state of today's status chip. */
type StatusLook = { icon: LucideIcon; accent: 'green' | 'orange' | 'blue' | 'purple'; tile: string };
const STATUS_LOOK: Record<HomeDailyLine['kind'], StatusLook> = {
  done: { icon: CheckCircle2, accent: 'green', tile: '#16402C' },
  active: { icon: Timer, accent: 'orange', tile: '#173A66' },
  ready: { icon: Dumbbell, accent: 'blue', tile: '#173A66' },
  empty: { icon: Sparkles, accent: 'purple', tile: '#2E2858' },
};

export function HomeHero() {
  const insets = useSafeAreaInsets();
  const { s: styles, u, g } = useHomeStyles();
  const { navigate, switchTab } = useNavigation();
  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const { data: profile } = useProfile();
  const unread = useQuery({
    queryKey: ['notifications', 'unread-count', user?.id],
    queryFn: () => getNotificationRuntime().inboxApi.unreadCount(),
    enabled: isAuthenticated,
    staleTime: 60_000,
  });
  const displayName = (profile?.name || user?.name || '').trim();
  const firstName = displayName.split(/\s+/)[0] || 'there';
  const initials =
    displayName
      .split(/\s+/)
      .map((name) => name[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || 'F';
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const hasUnread = (unread.data ?? 0) > 0;
  // TodayWorkout (always on Home) loads today's plan into the workout store; the hero only reads it.
  const todayStatus = useWorkoutStore((s) => s.todayStatus);
  const hasPlan = useWorkoutStore((s) => (s.plannedSession?.exercises?.length ?? 0) > 0);
  // AppShell loads the latest sessions into history at sign-in, so the streak counts within that window.
  const streak = useWorkoutStore((s) => workoutStreakDays(s.history.map((log) => log.completedAt)));
  const status = homeDailyLine({ status: todayStatus, hasPlan });
  const look = STATUS_LOOK[status.kind];
  const StatusIcon = look.icon;
  const statusColor = g.fg(g[look.accent]);

  return (
    <View style={[styles.hero, { paddingTop: insets.top + u(8) }]}>
      <View style={styles.topRow}>
        <BrandMark />
        <View style={styles.topActions}>
          <RoundIconButton
            icon={Bell}
            label={hasUnread ? 'Notifications, unread' : 'Notifications'}
            onPress={() => navigate('notifications')}
            dot={hasUnread}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open your profile"
            onPress={() => switchTab('profile')}
            style={({ pressed }) => [styles.avatar, pressed && styles.pressed]}
          >
            <MemberAvatar size={u(32)} fallback={<Text style={styles.initials}>{initials}</Text>} />
          </Pressable>
        </View>
      </View>

      <Text
        accessibilityRole="header"
        style={styles.greetTitle}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.8}
      >
        {greeting}, <Text style={styles.greetName}>{firstName}</Text> 👋
      </Text>

      {/* Today's status, with the streak beside it when there is one. */}
      <View style={styles.statusRow}>
        <View style={styles.statusChip} accessibilityRole="text" accessibilityLabel={status.text}>
          <View style={[styles.statusIcon, { backgroundColor: g.tint(look.tile) }]}>
            <StatusIcon size={u(13)} color={statusColor} strokeWidth={2.4} />
          </View>
          <Text style={styles.statusText} numberOfLines={2}>
            {status.text}
          </Text>
        </View>
        {streak > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${streak} day workout streak. Open workout history`}
            onPress={() => navigate('workoutHistory')}
            hitSlop={u(8)}
            style={({ pressed }) => [styles.streak, pressed && styles.pressed]}
          >
            <Flame size={u(13)} color={g.orange} fill={g.orange} strokeWidth={2} />
            <Text style={styles.streakText} numberOfLines={1}>
              {streak}-day
            </Text>
            <ChevronRight size={u(11)} color={g.muted} strokeWidth={2.4} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
