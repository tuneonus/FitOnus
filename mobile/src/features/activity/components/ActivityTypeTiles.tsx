import React from 'react';
import { View, Text, Pressable } from 'react-native';
import { Bike, ChevronRight, Footprints, PersonStanding, SportShoe, Waves, type LucideIcon } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { CardSheen } from '@/shared/components/glass';
import { type ActivityType, activityTypes } from '../constants/activity-types';
import { useActivityStyles } from '../screens/activity.styles';

const TILES: { type: ActivityType; icon: LucideIcon; bg: string; fg: string }[] = [
  { type: 'walking', icon: PersonStanding, bg: '#7A4A10', fg: '#FFB21E' },
  { type: 'running', icon: SportShoe, bg: '#6B2E2A', fg: '#FF7A6B' },
  { type: 'cycling', icon: Bike, bg: '#1F4D35', fg: '#3DDC84' },
  { type: 'swimming', icon: Waves, bg: '#1E3F7A', fg: '#9CCBFF' },
  { type: 'steps', icon: Footprints, bg: '#3B3570', fg: '#B9A6FF' },
];

export function ActivityTypeTiles() {
  const { navigate } = useNavigation();
  const { s, u, g: p } = useActivityStyles();
  return (
    <View>
      <View style={s.sectionHeader}>
        <Text accessibilityRole="header" style={s.sectionTitle}>
          By Activity · This Week
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="View all step activity"
          onPress={() => navigate('activityDetail', { type: 'steps' })}
          style={({ pressed }) => [s.viewAll, pressed && s.pressed]}
        >
          <Text style={s.viewAllText}>View All</Text>
          <ChevronRight size={u(12)} color={p.muted} strokeWidth={2.4} />
        </Pressable>
      </View>
      <View style={s.types}>
        {TILES.map(({ type, icon: Icon, bg, fg }) => {
          const meta = activityTypes[type];
          const value = meta.week === '—' ? 'No data' : meta.week;
          return (
            <Pressable
              key={type}
              accessibilityRole="button"
              accessibilityLabel={`${meta.label}, ${value}`}
              onPress={() => navigate('activityDetail', { type })}
              style={({ pressed }) => [s.type, pressed && s.pressed]}
            >
              <CardSheen />
              <View style={[s.typeIcon, { backgroundColor: p.tint(bg) }]}>
                <Icon size={u(15)} color={p.fg(fg)} strokeWidth={2.4} />
              </View>
              <Text style={s.typeLabel} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                {meta.label}
              </Text>
              <Text style={s.typeValue} numberOfLines={1}>
                {value}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
