import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useTheme } from '@/hooks/use-theme';
import { GlassGradient } from '@/shared/components/glass/artwork';

export function UserMessage({ text }: { text: string }) {
  const { colors } = useTheme();

  return (
    <View style={styles.container}>
      <View
        style={[
          styles.bubble,
          {
            backgroundColor: colors.accent,
          },
        ]}
      >
        {/* Glass chat: the user's own messages sit on the amber gradient. */}
        <GlassGradient
          direction="diagonal"
          stops={[
            [0, '#FFC02E', 1],
            [1, '#FF9414', 1],
          ]}
        />
        <Text style={[styles.bubbleText, { color: colors.accentInk }]}>{text}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginVertical: 4,
  },
  bubble: {
    maxWidth: '82%',
    borderRadius: 20,
    borderBottomRightRadius: 6,
    overflow: 'hidden',
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  bubbleText: {
    fontSize: 15,
    lineHeight: 20,
  },
});

