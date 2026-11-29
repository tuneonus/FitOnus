import React from 'react';
import { Pressable, StyleSheet, ViewStyle } from 'react-native';
import { useGlass } from '@/shared/theme/use-glass';
import { useTheme } from '@/hooks/use-theme';

export type IconButtonProps = {
  icon: React.ComponentType<{ size?: number; color?: string }>;
  onPress?: () => void;
  size?: number;
  iconSize?: number;
  variant?: 'ghost' | 'outline' | 'surface' | 'accent' | 'hero';
  disabled?: boolean;
  style?: ViewStyle;
  accessibilityLabel?: string;
  label?: string;
};

export function IconButton({
  icon: Icon,
  onPress,
  size = 44,
  iconSize = 20,
  variant = 'surface',
  disabled = false,
  style,
  accessibilityLabel,
  label,
}: IconButtonProps) {
  const { colors } = useTheme();
  const g = useGlass();
  const a11yLabel = accessibilityLabel || label;

  // Default: the round frosted glass button used across the glass screens.
  let bgColor = g.shade(0.75);
  let iconColor = colors.ink;
  let borderColor = g.line;
  let borderWidth = 1;

  switch (variant) {
    case 'ghost':
      bgColor = 'transparent';
      iconColor = colors.ink;
      borderWidth = 0;
      break;
    case 'outline':
      bgColor = g.shade(0.75);
      iconColor = colors.ink;
      borderColor = g.line;
      break;
    case 'surface':
      bgColor = g.field(0.85);
      iconColor = colors.ink;
      break;
    case 'accent':
      bgColor = colors.accent;
      iconColor = colors.accentInk;
      borderWidth = 0;
      break;
    case 'hero':
      bgColor = 'rgba(244, 244, 238, 0.12)';
      iconColor = colors.heroInk;
      borderWidth = 0;
      break;
  }

  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      accessibilityLabel={a11yLabel}
      style={({ pressed }) => [
        styles.button,
        {
          transform: [{ scale: pressed && !disabled ? 0.94 : 1 }],
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: bgColor,
          borderColor,
          borderWidth,
          opacity: disabled ? 0.4 : pressed ? 0.75 : 1,
        },
        style,
      ]}
    >
      <Icon size={iconSize} color={iconColor} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    justifyContent: 'center',
    alignItems: 'center',
  },
});
