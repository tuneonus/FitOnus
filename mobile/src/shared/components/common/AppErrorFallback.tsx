import React, { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { ErrorBoundaryProps } from 'expo-router';
import { darkGlassTheme as g, glassAccents } from '@/shared/theme/glass';
import { logger } from '@/utils/logger';

/**
 * App-wide render-error recovery, exported as the root layout's `ErrorBoundary`. It replaces the crashed tree with
 * a retry screen instead of closing the app. It renders outside the providers (they may be what failed), so it uses
 * static dark-theme tokens and no hooks from the app.
 */
export function AppErrorFallback({ error, retry }: ErrorBoundaryProps) {
  useEffect(() => {
    logger.error('Unhandled render error', error);
  }, [error]);

  return (
    <View style={styles.root} accessibilityRole="alert">
      <Text style={styles.title}>Something went wrong</Text>
      <Text style={styles.body}>
        FitOnus hit an unexpected problem. Your saved data is safe. Try again to reload the app.
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Try again"
        onPress={() => {
          void retry();
        }}
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
      >
        <Text style={styles.buttonText}>Try again</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    backgroundColor: g.bg,
  },
  title: { fontSize: 20, fontWeight: '700', color: g.ink, textAlign: 'center' },
  body: { fontSize: 14, lineHeight: 20, color: g.muted, textAlign: 'center', marginTop: 8 },
  button: {
    marginTop: 24,
    minHeight: 48,
    paddingHorizontal: 28,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: glassAccents.orange,
  },
  pressed: { opacity: 0.85 },
  buttonText: { fontSize: 15, fontWeight: '700', color: glassAccents.onAccent },
});
