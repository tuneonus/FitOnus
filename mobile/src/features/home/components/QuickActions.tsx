import React from 'react';
import { Text, Pressable, View, useWindowDimensions } from 'react-native';
import { Droplet, Dumbbell, Scale, UtensilsCrossed } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { useHomeStyles } from '../screens/home.styles';
import { GlassGradient } from '@/shared/components/glass';

/**
 * Four tinted glass tiles: meal (blue), water (cyan), workout (green), weight (purple). Each uses the same pattern:
 * a saturated top fading to a dark tint of its hue, with a 0.75-alpha border in the tile's accent.
 */
export function QuickActions({ onLogMeal, onLogWater }: { onLogMeal: () => void; onLogWater: () => void }) {
  const { navigate, switchTab } = useNavigation();
  const { s: styles, u, g } = useHomeStyles();
  const { width, fontScale } = useWindowDimensions();
  const compact = width < 360 || fontScale > 1.25;

  const actions = [
    {
      label: 'Log Meal',
      icon: <UtensilsCrossed size={u(18)} color={g.amber} strokeWidth={2.2} />,
      border: 'rgba(61, 169, 245, 0.75)',
      stops: [[0, '#1A5FA8', 1], [1, '#16233A', 1]] as const,
      onPress: onLogMeal,
    },
    {
      label: 'Log Water',
      icon: <Droplet size={u(18)} color={g.blue} fill={g.blue} />,
      border: 'rgba(64, 200, 232, 0.75)',
      stops: [[0, '#12708F', 1], [1, '#142A38', 1]] as const,
      onPress: onLogWater,
    },
    {
      label: 'Workout',
      icon: <Dumbbell size={u(18)} color={g.green} strokeWidth={2.4} />,
      border: 'rgba(46, 212, 122, 0.75)',
      stops: [[0, '#177A45', 1], [1, '#132A24', 1]] as const,
      onPress: () => switchTab('train'),
    },
    {
      label: 'Log Weight',
      icon: (
        <View style={styles.weightIcon}>
          <Scale size={u(13)} color="#FFFFFF" strokeWidth={2.2} />
        </View>
      ),
      border: 'rgba(169, 139, 250, 0.75)',
      stops: [[0, '#5A44B0', 1], [1, '#1E1C3C', 1]] as const,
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
