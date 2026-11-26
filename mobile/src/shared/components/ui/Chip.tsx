import React from 'react';
import { TouchableOpacity, Text, StyleSheet, ViewStyle } from 'react-native';
import { premium } from '@/shared/theme/premium';
import { useGlass } from '@/shared/theme/use-glass';
import { useTheme } from '@/hooks/use-theme';

export type ChipProps = {
  appearance?: 'default' | 'premium';
  label?: string | undefined;
  children?: React.ReactNode | undefined;
  selected?: boolean | undefined;
  onPress?: (() => void) | undefined;
  style?: ViewStyle | undefined;
  icon?: React.ComponentType<{ size?: number; color?: string }> | undefined;
};

export function Chip({
  appearance = 'default',
  label,
  children,
  selected = false,
  onPress,
  style,
  icon: Icon,
}: ChipProps) {
  const { colors } = useTheme();
  const g = useGlass();

  const textLabel = label ?? (typeof children === 'string' ? children : '');
  // Glass chip: frosted field, peach when selected.
  const bgColor = selected ? g.peach : g.field(0.8);
  const textColor = selected ? g.peachInk : colors.ink;

  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={textLabel}
      activeOpacity={0.75}
      onPress={onPress}
      style={[
        styles.chip,
        appearance === 'premium' && {
          height: undefined,
          minHeight: premium.layout.touch,
          paddingVertical: 12,
          borderRadius: 999,
        },
        {
          backgroundColor: bgColor,
          borderColor: selected ? g.peach : g.line,
        },
        style,
      ]}
    >
      {Icon ? <Icon size={14} color={textColor} /> : null}
      <Text style={[styles.label, { color: textColor }]}>{textLabel}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  chip: {
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    letterSpacing: -0.1,
  },
});
