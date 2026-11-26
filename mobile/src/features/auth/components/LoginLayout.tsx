import React from 'react';
import { View, Text, Pressable, StatusBar, useWindowDimensions } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft } from 'lucide-react-native';

import { useNavigation } from '@/app/navigation/NavigationContext';
import { useLoginTheme } from '../screens/login.styles';
import { LoginHero, LoginSweep } from './login-artwork';

/** The keyboard-aware glass canvas shared by Login and Register (hero, brand, title and form). */
export function LoginLayout({
  children,
  title = 'Welcome',
  accent = 'back',
  subtitle = 'Log in to pick up your training, meals and progress.',
  compact = false,
}: {
  children: React.ReactNode;
  /** Shorter hero and one-line title so a longer form (Register) fits the screen without scrolling. */
  compact?: boolean;
  /** Title text before the amber accent word. */
  title?: string;
  accent?: string;
  subtitle?: string;
}) {
  const { styles, palette: loginPalette } = useLoginTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { goBack } = useNavigation();
  return (
    <View style={styles.root}>
      <StatusBar barStyle={loginPalette.statusBar} />
      <KeyboardAwareScrollView
        contentContainerStyle={styles.scroll}
        bottomOffset={24}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.stage}>
          <LoginSweep />
          <View
            style={[
              styles.content,
              {
                paddingTop: insets.top + 8,
                paddingBottom: Math.max(insets.bottom + 20, 32),
                paddingLeft: (width < 360 ? 18 : 24) + insets.left,
                paddingRight: (width < 360 ? 18 : 24) + insets.right,
              },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Go back"
              onPress={goBack}
              style={({ pressed }) => [styles.back, pressed && styles.pressed]}
            >
              <ArrowLeft size={24} color={loginPalette.white} aria-hidden />
            </Pressable>
            <LoginHero compact={compact} />
            <View style={styles.introduction}>
              <Text
                accessibilityRole="header"
                style={[styles.title, compact ? styles.titleSmall : width < 360 && styles.titleCompact]}
              >
                {title} <Text style={styles.brandAccent}>{accent}</Text>
              </Text>
              <Text style={[styles.subtitle, compact && styles.subtitleSmall]}>{subtitle}</Text>
            </View>
            {children}
          </View>
        </View>
      </KeyboardAwareScrollView>
    </View>
  );
}
