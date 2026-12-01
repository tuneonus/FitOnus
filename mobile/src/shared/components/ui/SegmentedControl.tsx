import { premium } from '@/shared/theme/premium';
import React from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ViewStyle,
  useWindowDimensions,
} from 'react-native';
import { useGlass } from '@/shared/theme/use-glass';
import { PillGradient } from '@/shared/components/glass/artwork';
import { useTheme } from '@/hooks/use-theme';

export type SegmentedControlProps<T extends string> = {
  appearance?: 'default' | 'premium';
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  label?: string;
  style?: ViewStyle;
};

export function SegmentedControl<T extends string>({
  appearance = 'default',
  options,
  value,
  onChange,
  style,
}: SegmentedControlProps<T>) {
  const { colors } = useTheme();
  const g = useGlass();
  const { width, fontScale } = useWindowDimensions();
  const wrapped = appearance === 'premium' && (width < 380 || fontScale > 1.2);

  return (
    <View
      style={[
        styles.container,
        appearance === 'premium' && {
          borderRadius: wrapped ? premium.radius.hero : 999,
          flexWrap: 'wrap',
          gap: 4,
        },
        { backgroundColor: g.field(0.8), borderColor: g.line },
        style,
      ]}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <TouchableOpacity
            key={option.value}
            accessibilityRole="button"
            accessibilityLabel={option.label}
            accessibilityState={{ selected: active }}
            activeOpacity={0.8}
            onPress={() => onChange(option.value)}
            style={[
              styles.optionButton,
              appearance === 'premium' && {
                height: undefined,
                minHeight: premium.layout.touch,
                paddingVertical: 12,
                borderRadius: 999,
                ...(wrapped ? { flexBasis: '45%', flexGrow: 1 } : {}),
              },
              active && styles.activeButton,
            ]}
          >
            {active ? <PillGradient from={g.amberLight} to={g.orange} /> : null}
            <Text
              style={[
                styles.optionText,
                {
                  color: active ? g.onAccent : colors.ink,
                  fontWeight: active ? '700' : '500',
                },
              ]}
              numberOfLines={appearance === 'premium' ? undefined : 1}
              adjustsFontSizeToFit={appearance !== 'premium'}
              minimumFontScale={0.82}
            >
              {option.label}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    borderRadius: 999,
    borderWidth: 1,
    padding: 3,
    alignItems: 'center',
  },
  optionButton: {
    flex: 1,
    height: 38,
    borderRadius: 999,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  activeButton: {
    shadowColor: '#2E8CF0',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
  },
  optionText: {
    fontSize: 13,
    letterSpacing: -0.2,
  },
});
