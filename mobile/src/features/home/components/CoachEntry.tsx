import React from 'react';
import { View, Text, Pressable } from 'react-native';
import { Image } from 'expo-image';
import { MessageSquareMore } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { useHomeStyles } from '../screens/home.styles';
import { CardSheen } from '@/shared/components/glass';

export function CoachEntry() {
  const { switchTab } = useNavigation();
  const { s: styles, u, g } = useHomeStyles();
  return (
    <View style={styles.coach}>
      <CardSheen />
      <Image
        source={require('../../../../assets/images/home-coach-bot.png')}
        style={styles.bot}
        contentFit="contain"
        accessible={false}
      />
      <View style={styles.coachCopy}>
        <Text accessibilityRole="header" numberOfLines={1} style={styles.coachTitle}>
          AI Coach
        </Text>
        <Text numberOfLines={2} style={styles.coachBody}>
          Your fitness, nutrition & wellness guide.
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        onPress={() => switchTab('coach')}
        style={({ pressed }) => [styles.askButton, pressed && styles.pressed]}
      >
        <MessageSquareMore size={u(12)} color={g.amberText} />
        <Text numberOfLines={1} style={styles.askText}>
          Ask Coach
        </Text>
      </Pressable>
    </View>
  );
}
