import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import { GlassGradient } from '@/shared/components/glass/artwork';
import { tabBarPalette } from '@/shared/components/common/BottomNav';
import { useTheme } from '@/hooks/use-theme';

/**
 * Header "Skip" button drawn like the active tab in the Home tab bar: the same amber glass tile (tint, glossy top
 * half, bright top edge, glow) and amber label, from the tab bar's own palette in light and dark themes.
 */
export function SkipPill({
  onPress,
  disabled,
  accessibilityHint,
}: {
  onPress: () => void;
  disabled?: boolean;
  accessibilityHint?: string;
}) {
  const { isDark } = useTheme();
  const palette = tabBarPalette(isDark);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Skip"
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      hitSlop={6}
      onPress={onPress}
      style={({ pressed }) => [
        styles.pill,
        { borderColor: palette.highlightBorder, boxShadow: palette.tileGlow },
        (pressed || disabled) && styles.dimmed,
      ]}
    >
      <View style={styles.clip} pointerEvents="none">
        <GlassGradient
          direction="diagonal"
          stops={[
            [0, palette.highlight[0][0], palette.highlight[0][1]],
            [1, palette.highlight[1][0], palette.highlight[1][1]],
          ]}
        />
        <View style={styles.sheen}>
          <GlassGradient
            stops={[
              [0, palette.tileSheen[0][0], palette.tileSheen[0][1]],
              [1, palette.tileSheen[1][0], palette.tileSheen[1][1]],
            ]}
          />
        </View>
        <View style={[styles.edge, { borderTopColor: palette.tileEdge }]} />
      </View>
      <Text style={[styles.label, { color: palette.active }]}>Skip</Text>
      <ChevronRight size={15} color={palette.activeIcon} strokeWidth={2.5} />
    </Pressable>
  );
}

const RADIUS = 18;

const styles = StyleSheet.create({
  pill: {
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingLeft: 14,
    paddingRight: 10,
    borderRadius: RADIUS,
    borderWidth: 1,
  },
  dimmed: { opacity: 0.6 },
  clip: { ...StyleSheet.absoluteFill, borderRadius: RADIUS - 1, overflow: 'hidden' },
  sheen: { position: 'absolute', top: 0, left: 0, right: 0, height: '52%' },
  edge: { ...StyleSheet.absoluteFill, borderRadius: RADIUS - 1, borderTopWidth: 1.2 },
  label: { fontSize: 13, fontWeight: '800', letterSpacing: -0.1 },
});
