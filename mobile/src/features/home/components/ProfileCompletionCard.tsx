import React, { useEffect, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ChevronRight, UserRoundPen, X } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { useAuthStore } from '@/features/auth/stores/auth-store';
import { useProfile } from '@/features/profile/hooks/use-profile';
import { PROFILE_GAP_TOTAL, profileGaps } from '@/features/onboarding/utils/onboarding';
import { glassSurface } from '@/shared/components/glass/glass.styles';
import type { GlassTheme } from '@/shared/theme/glass';
import { useGlassStyles, type DesignUnit } from '@/shared/theme/use-glass';

const dismissedKey = (userId: string) => `fitonus.home.profileCompletionDismissed.${userId}`;

/**
 * Progressive profile completion: after the three-screen onboarding, offers the optional details that are still
 * missing (training style, equipment, session length, food preferences) and opens the screen that edits each one.
 * Dismissing hides it for this member on this device; the same details are also asked where they are used.
 */
export function ProfileCompletionCard() {
  const { s, u, g } = useGlassStyles(createStyles);
  const { navigate } = useNavigation();
  const userId = useAuthStore((st) => st.user?.id);
  const { data: profile } = useProfile();
  // null while the stored choice is read, so the card never flashes in and out.
  const [dismissed, setDismissed] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    setDismissed(null);
    if (!userId) return;
    AsyncStorage.getItem(dismissedKey(userId))
      .then((value) => active && setDismissed(value === '1'))
      .catch(() => active && setDismissed(false));
    return () => {
      active = false;
    };
  }, [userId]);

  if (!userId || !profile?.onboardingCompleted || dismissed !== false) return null;
  const gaps = profileGaps(profile);
  if (gaps.length === 0) return null;
  const done = PROFILE_GAP_TOTAL - gaps.length;

  const dismiss = () => {
    setDismissed(true);
    AsyncStorage.setItem(dismissedKey(userId), '1').catch(() => {});
  };

  return (
    <View style={s.card} accessibilityLabel="Finish your profile">
      <View style={s.header}>
        <UserRoundPen size={u(13)} color={g.amber} strokeWidth={2.4} />
        <Text style={s.eyebrow}>Finish your profile</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss finish your profile"
          hitSlop={12}
          onPress={dismiss}
          style={({ pressed }) => [s.close, pressed && s.pressed]}
        >
          <X size={u(14)} color={g.muted} />
        </Pressable>
      </View>
      <Text style={s.title}>A few details make your plans fit better.</Text>
      <View
        accessibilityRole="progressbar"
        accessibilityLabel={`${done} of ${PROFILE_GAP_TOTAL} details added`}
        accessibilityValue={{ min: 0, max: PROFILE_GAP_TOTAL, now: done }}
        style={s.track}
      >
        <View style={[s.fill, { width: `${(done / PROFILE_GAP_TOTAL) * 100}%` }]} />
      </View>
      <View style={s.list}>
        {gaps.map((gap) => (
          <Pressable
            key={gap.key}
            accessibilityRole="button"
            accessibilityLabel={`Add ${gap.label.toLowerCase()}`}
            onPress={() => navigate(gap.route)}
            style={({ pressed }) => [s.row, pressed && s.pressed]}
          >
            <Text style={s.rowText}>{gap.label}</Text>
            <ChevronRight size={u(14)} color={g.muted} />
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function createStyles(u: DesignUnit, g: GlassTheme) {
  return StyleSheet.create({
    card: { ...glassSurface(u, g), paddingTop: u(9), paddingHorizontal: u(15), paddingBottom: u(6) },
    header: { flexDirection: 'row', alignItems: 'center', gap: u(6), minHeight: u(18) },
    eyebrow: { flex: 1, fontSize: u(10.5), fontWeight: '600', color: g.amberText },
    close: { width: u(24), height: u(24), alignItems: 'center', justifyContent: 'center' },
    pressed: { opacity: 0.75 },
    title: { fontSize: u(13), lineHeight: u(17), fontWeight: '600', color: g.ink, marginTop: u(4) },
    track: { height: u(4), borderRadius: u(2), backgroundColor: g.track, marginTop: u(9), overflow: 'hidden' },
    fill: { height: '100%', borderRadius: u(2), backgroundColor: g.amber },
    list: { marginTop: u(4) },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: u(36),
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: g.line,
    },
    rowText: { flex: 1, fontSize: u(12), color: g.inkSoft },
  });
}
