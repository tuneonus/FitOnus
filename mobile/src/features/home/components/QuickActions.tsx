import React from 'react';
import { Text, Pressable, View, useWindowDimensions } from 'react-native';
import { Droplet, Dumbbell, Scale, UtensilsCrossed } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { useHomeStyles } from '../screens/home.styles';
import { GlassGradient } from '@/shared/components/glass';

/** Four tinted glass tiles: meal (orange), water (blue), workout (green), weight (purple). */
export function QuickActions({ onLogMeal, onLogWater }: { onLogMeal: () => void; onLogWater: () => void }) {
  const { navigate, switchTab } = useNavigation();
  const { s: styles, u, g } = useHomeStyles();
  const { width, fontScale } = useWindowDimensions();
  const compact = width < 360 || fontScale > 1.25;

  const actions = [
    {
      label: 'Log Meal',
      icon: <UtensilsCrossed size={u(18)} color={g.amber} strokeWidth={2.2} />,
      border: 'rgba(255, 170, 40, 0.75)',
      stops: [[0, '#9A5A12', 1], [1, '#3A2A1C', 1]] as const,
      onPress: onLogMeal,
    },
    {
      label: 'Log Water',
      icon: <Droplet size={u(18)} color={g.blue} fill={g.blue} />,
      border: 'rgba(90, 150, 220, 0.4)',
      stops: [[0, '#1F3550', 1], [1, '#16243A', 1]] as const,
      onPress: onLogWater,
    },
    {
      label: 'Workout',
      icon: <Dumbbell size={u(18)} color={g.green} strokeWidth={2.4} />,
      border: 'rgba(60, 190, 120, 0.4)',
      stops: [[0, '#173A33', 1], [1, '#13282A', 1]] as const,
      onPress: () => switchTab('train'),
    },
    {
      label: 'Log Weight',
      icon: (
        <View style={styles.weightIcon}>
          <Scale size={u(13)} color="#FFFFFF" strokeWidth={2.2} />
        </View>
      ),
      border: 'rgba(140, 120, 240, 0.45)',
      stops: [[0, '#2C2C5C', 1], [1, '#1C1F40', 1]] as const,
      onPress: () => navigate('weight'),
    },
  ];

  return (
    <View style={styles.actions}>
      {actions.map(({ label, icon, border, stops, onPress }) => (
        <Pressable
          key={label}
          accessibilityRole="button"
          accessibilityLabel={label}
          onPress={onPress}
          style={({ pressed }) => [
            styles.action,
            compact && styles.actionCompact,
            { borderColor: border },
            pressed && styles.pressed,
          ]}
        >
          <GlassGradient stops={stops.map(([o, c, a]) => [o, g.tint(c), a] as const)} />
          {icon}
          <Text style={styles.actionLabel} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
            {label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
