import React from 'react';
import { View, Text, Pressable } from 'react-native';
import {
  ChevronRight,
  Dumbbell,
  History,
  Scale,
  UtensilsCrossed,
  type LucideIcon,
} from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import type { RouteName } from '@/app/navigation/routes';
import type { RecentActivity as RecentItem } from '@/features/dashboard/api/dashboard-repository';
import { CardSheen } from '@/shared/components/glass';
import { useSettingsStore } from '@/shared/stores/settingsStore';
import { kgToLb } from '@/shared/utils/unit-conversion';
import { useHomeStyles } from '../screens/home.styles';

const LOOK: Record<
  RecentItem['type'],
  { icon: LucideIcon; accent: 'green' | 'amber' | 'purple'; route: RouteName }
> = {
  workout: { icon: Dumbbell, accent: 'green', route: 'workoutHistory' },
  meal: { icon: UtensilsCrossed, accent: 'amber', route: 'nutrition' },
  weight: { icon: Scale, accent: 'purple', route: 'weight' },
};

/** The dashboard's latest workouts, meals and weigh-ins (up to five). Hidden until there is something to show. */
export function RecentActivity({ items }: { items: RecentItem[] | undefined }) {
  const { navigate } = useNavigation();
  const { s: styles, u, g } = useHomeStyles();
  const imperial = useSettingsStore((s) => s.units) === 'imperial';
  if (!items?.length) return null;

  // The server writes weigh-ins as "<kg> kg"; show them in the member's units.
  const subtitle = (item: RecentItem) => {
    const kg = item.type === 'weight' ? Number.parseFloat(item.subtitle) : Number.NaN;
    if (!Number.isFinite(kg)) return item.subtitle;
    return imperial ? `${(kgToLb(kg) ?? kg).toFixed(1)} lb` : `${kg.toFixed(1)} kg`;
  };

  return (
    <View style={styles.trendCard}>
      <CardSheen />
      <View style={styles.cardHeader}>
        <History size={u(17)} color={g.amber} strokeWidth={2.2} />
        <Text accessibilityRole="header" style={styles.cardTitle}>
          Recent Activity
        </Text>
      </View>
      <View style={{ marginTop: u(4) }}>
        {items.map((item, index) => {
          const look = LOOK[item.type] ?? LOOK.workout;
          const color = g[look.accent];
          return (
            <Pressable
              key={`${item.type}-${item.id}`}
              accessibilityRole="button"
              accessibilityLabel={`${item.title}, ${subtitle(item)}, ${item.timestamp}`}
              onPress={() => navigate(look.route)}
              style={({ pressed }) => [
                styles.activityRow,
                index === items.length - 1 && styles.activityRowLast,
                pressed && styles.pressed,
              ]}
            >
              <View style={[styles.activityIcon, { backgroundColor: `${color}26` }]}>
                <look.icon size={u(15)} color={g.fg(color)} strokeWidth={2.2} />
              </View>
              <View style={styles.activityCopy}>
                <Text style={styles.activityTitle} numberOfLines={1}>
                  {item.title}
                </Text>
                <Text style={styles.activitySub} numberOfLines={1}>
                  {subtitle(item)}
                </Text>
              </View>
              <Text style={styles.activityTime}>{item.timestamp}</Text>
              <ChevronRight size={u(12)} color={g.muted} strokeWidth={2.4} />
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
