import React from 'react';
import { View } from 'react-native';
import { useSubscriptionStyles } from '../screens/subscription.styles';

/** Glass progress bar for allowance usage (0–100). */
export function UsageBar({ percent, color, thin = false }: { percent: number; color: string; thin?: boolean }) {
  const { s } = useSubscriptionStyles();
  const width = `${Math.max(0, Math.min(100, percent))}%` as const;
  return (
    <View style={thin ? s.barThin : s.bar} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: percent }}>
      <View style={[s.barFill, { width, backgroundColor: color }]} />
    </View>
  );
}
