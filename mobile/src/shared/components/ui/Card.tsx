import React from 'react';
import { View, StyleSheet, ViewStyle } from 'react-native';
import { useTheme } from '@/hooks/use-theme';
import { premium } from '@/shared/theme/premium';
import { useGlass } from '@/shared/theme/use-glass';
import { CardSheen } from '@/shared/components/glass/artwork';

export type CardProps = {
  children?: React.ReactNode;
  padded?: boolean;
  tone?: 'default' | 'muted' | 'hero' | 'accent';
  appearance?: 'default' | 'premium';
  style?: ViewStyle;
};

/**
 * Frosted glass surface container. All cards share one radius and the glass sheen so screens read as one
 * system; `premium` only adds more breathing room for hero content.
 */
export function Card({
  children,
  padded = true,
  tone = 'default',
  appearance = 'default',
  style,
}: CardProps) {
  const { colors, isDark } = useTheme();
  const g = useGlass();

  let bgColor = colors.surface;
  let borderColor = g.line;

  if (tone === 'muted') {
    bgColor = g.field(isDark ? 0.8 : 0.7);
  } else if (tone === 'hero') {
    bgColor = colors.hero;
    borderColor = 'rgba(150, 172, 210, 0.22)';
  } else if (tone === 'accent') {
    bgColor = colors.accentSoft;
    borderColor = 'rgba(255, 170, 40, 0.4)';
  }

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: bgColor,
          borderColor,
          padding: padded ? (appearance === 'premium' ? premium.space.xl : 18) : 0,
          borderRadius: appearance === 'premium' ? premium.radius.hero : premium.radius.card,
          // Soft ink-tinted shadow on resting surfaces; dark themes rely on the border.
          ...(tone === 'default' && !isDark ? restingShadow : null),
        },
        style,
      ]}
    >
      {tone === 'default' ? <CardSheen /> : null}
      {children}
    </View>
  );
}

const restingShadow: ViewStyle = { boxShadow: '0px 2px 10px rgba(14, 23, 38, 0.06)' };

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    overflow: 'hidden',
  },
});
