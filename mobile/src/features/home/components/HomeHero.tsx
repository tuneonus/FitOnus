import React from 'react';
import { View, Text, Pressable } from 'react-native';
import { Image } from 'expo-image';
import { useQuery } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Bell } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { useAuthStore } from '@/features/auth/stores/auth-store';
import { useProfile } from '@/features/profile/hooks/use-profile';
import { MemberAvatar } from '@/features/profile/components/member-avatar';
import { getNotificationRuntime } from '@/features/notifications/services/notification-runtime';
import { useHomeStyles } from '../screens/home.styles';
import { BrandMark, PhotoFade, RoundIconButton, useScreenBleed } from '@/shared/components/glass';

export function HomeHero() {
  const insets = useSafeAreaInsets();
  const bleed = useScreenBleed();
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
  const greeting = hour < 12 ? 'Good Morning,' : hour < 17 ? 'Good Afternoon,' : 'Good Evening,';
  const hasUnread = (unread.data ?? 0) > 0;

  return (
    <View style={[styles.hero, { paddingTop: insets.top + u(2) }]}>
      {/* Starts below the brand row, as in the approved mockup, so the logo sits on the plain sky. */}
      <View pointerEvents="none" style={[styles.heroPhoto, { top: insets.top + u(34), right: -bleed }]}>
        <Image
          source={require('../../../../assets/images/home-hero.jpg')}
          style={styles.fill}
          contentFit="cover"
          contentPosition="right"
          accessible={false}
        />
        <PhotoFade />
      </View>

      <View style={styles.brandRow}>
        <BrandMark />
      </View>

      <View style={styles.userRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open your profile"
          onPress={() => switchTab('profile')}
          style={({ pressed }) => [styles.avatar, pressed && styles.pressed]}
        >
          <MemberAvatar size={u(37)} fallback={<Text style={styles.initials}>{initials}</Text>} />
        </Pressable>
        <View style={styles.userCopy}>
          <Text style={styles.greeting}>{greeting}</Text>
          <Text accessibilityRole="header" style={styles.name} numberOfLines={1}>
            {firstName} 👋
          </Text>
        </View>
        <View style={styles.bell}>
          <RoundIconButton
            icon={Bell}
            label={hasUnread ? 'Notifications, unread' : 'Notifications'}
            onPress={() => navigate('notifications')}
            dot={hasUnread}
          />
        </View>
      </View>

      <Text style={styles.headline}>
        Stay Consistent,{'\n'}
        <Text style={{ color: g.amberText }}>Get Fitter.</Text>
      </Text>
    </View>
  );
}
