import React from 'react';
import { View, Text, Pressable } from 'react-native';
import { ChevronRight, Droplet, Flame, Goal, Leaf, Utensils } from 'lucide-react-native';
import { ProgressRing } from '@/shared/components/charts/ProgressRing';
import { useHomeStyles } from '../screens/home.styles';
import { type HomeNutrition, progressRatio } from '../utils/home-overview';
import { CardSheen, GlassBar } from '@/shared/components/glass';

const fmt = (value: number | null) => (value === null ? '—' : Math.round(value).toLocaleString());

export function TodayProgress({ overview, onOpen }: { overview: HomeNutrition; onOpen: () => void }) {
  const { s: styles, u, g } = useHomeStyles();
  const { totals, goals } = overview;
  const ratio = progressRatio(totals.kcal, goals.kcal);
  const macros = [
    { label: 'Protein', icon: Utensils, color: g.amber, value: totals.protein, goal: goals.protein },
    { label: 'Carbs', icon: Leaf, color: g.blue, value: totals.carbs, goal: goals.carbs },
    { label: 'Fat', icon: Droplet, color: g.purple, value: totals.fat, goal: goals.fat },
  ];

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Today's progress: ${Math.round(ratio * 100)}% of calorie goal. Open nutrition`}
      onPress={onOpen}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <CardSheen />
      <View style={styles.cardHeader}>
        <Goal size={u(17)} color={g.amber} strokeWidth={2.2} />
        <Text style={styles.cardTitle}>Today’s Progress</Text>
        <View style={styles.link}>
          <Text style={styles.linkText}>Daily Goal</Text>
          <ChevronRight size={u(12)} color={g.muted} strokeWidth={2.4} />
        </View>
      </View>

      <View style={styles.progressBody}>
        <ProgressRing size={u(102)} stroke={u(7)} value={ratio} color={g.orange} trackColor={g.track}>
          <Flame size={u(15)} color={g.orangeDeep} fill={g.orangeDeep} />
          <Text style={styles.ringValue}>{Math.round(ratio * 100)}%</Text>
          <Text style={styles.ringCaption}>
            {goals.kcal === null ? 'no goal set' : `of ${fmt(goals.kcal)} kcal`}
          </Text>
        </ProgressRing>
        <View style={styles.divider} />
        <View style={styles.macros}>
          {macros.map(({ label, icon: Icon, color, value, goal }) => (
            <View key={label} style={styles.macro}>
              <Icon size={u(14)} color={color} fill={label === 'Protein' ? 'none' : color} />
              <View style={styles.macroCopy}>
                <View style={styles.macroTop}>
                  <Text style={styles.macroLabel}>{label}</Text>
                  <Text style={styles.macroValue}>
                    {fmt(value)} / {goal === null ? '—' : `${fmt(goal)} g`}
                  </Text>
                </View>
                <GlassBar value={progressRatio(value, goal)} color={color} />
              </View>
            </View>
          ))}
        </View>
      </View>
    </Pressable>
  );
}
