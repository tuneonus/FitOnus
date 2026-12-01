import React, { useId } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Image } from 'expo-image';
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import { ArrowRight } from 'lucide-react-native';
import { Logo } from '@/shared/components/common/Logo';
import { useLoginTheme } from '../screens/login.styles';
import { BRAND } from '../../../shared/constants/brand';

/** Screen-local overlays for the photo, input glass and orange action button. */
export function LoginGradient({ variant }: { variant: 'photo' | 'glass' | 'button' }) {
  const { styles, palette: loginPalette } = useLoginTheme();
  const id = `login-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const stops =
    variant === 'photo'
      ? [
          { offset: '0', color: loginPalette.navy, opacity: 0.08 },
          { offset: '0.58', color: loginPalette.navy, opacity: 0 },
          { offset: '1', color: loginPalette.navy, opacity: 1 },
        ]
      : variant === 'glass'
        ? [
            { offset: '0', color: loginPalette.glass, opacity: 0.045 },
            { offset: '1', color: loginPalette.glass, opacity: 0 },
          ]
        : [
            { offset: '0', color: '#60C2FF', opacity: 1 },
            { offset: '0.5', color: loginPalette.amber, opacity: 1 },
            { offset: '1', color: loginPalette.orange, opacity: 1 },
          ];
  return (
    <Svg
      style={StyleSheet.absoluteFill}
      width="100%"
      height="100%"
      viewBox="0 0 1 1"
      preserveAspectRatio="none"
      pointerEvents="none"
      aria-hidden
    >
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2={variant === 'button' ? '1' : '0'} y2="1">
          {stops.map(({ offset, color, opacity }) => (
            <Stop key={offset} offset={offset} stopColor={color} stopOpacity={opacity} />
          ))}
        </LinearGradient>
      </Defs>
      <Rect width="1" height="1" fill={`url(#${id})`} />
    </Svg>
  );
}

/** Arrow on the amber Login / Register buttons, in the dark "on accent" colour for both themes. */
export function LoginArrow({ size = 20 }: { size?: number }) {
  const { palette: loginPalette } = useLoginTheme();
  return <ArrowRight size={size} color={loginPalette.onAccent} aria-hidden />;
}

/** Decorative fitness hero; the brand and all copy remain native and accessible. */
export function LoginHero({ compact = false }: { compact?: boolean }) {
  const { styles } = useLoginTheme();
  const { height, width, fontScale } = useWindowDimensions();
  // Sized so Login (and the compact Register) fit a phone screen without scrolling.
  const minHeight = compact
    ? Math.max(Math.min(120, height * 0.13), 96 * fontScale)
    : Math.max(Math.min(200, Math.max(160, height * 0.2)), 142 * fontScale);
  return (
    <View style={[styles.hero, { minHeight }]}>
      <View pointerEvents="none" style={styles.photo}>
        <Image
          source={require('../../../../assets/images/login-athlete.png')}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          // Anchored to the top: a shorter hero (Register) crops from the bottom, never the athlete's head.
          contentPosition="top"
          accessible={false}
        />
        <LoginGradient variant="photo" />
      </View>
      <View
        style={styles.brand}
        accessible
        accessibilityRole="image"
        accessibilityLabel={`${BRAND.productName}. Train, eat, track, transform.`}
      >
        <Logo size={compact ? 36 : width < 360 ? 44 : 52} />
        <Text style={[styles.wordmark, compact && styles.wordmarkSmall]}>
          Fit<Text style={styles.brandAccent}>Onus</Text>
        </Text>
        <Text style={styles.tagline}>Train • Eat • Track • Transform</Text>
      </View>
    </View>
  );
}

/** Decorative amber ribbon anchored below the form. */
export function LoginSweep() {
  const { styles, palette: loginPalette } = useLoginTheme();
  const id = `sweep-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <Svg
      width="100%"
      height={76}
      viewBox="0 0 440 76"
      preserveAspectRatio="none"
      style={styles.sweep}
      pointerEvents="none"
      aria-hidden
    >
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor={loginPalette.amber} />
          <Stop offset="1" stopColor={loginPalette.orange} stopOpacity={0.1} />
        </LinearGradient>
      </Defs>
      <Path d="M0 35C137 -24 199 135 440 0C233 161 127 1 0 51Z" fill={`url(#${id})`} />
    </Svg>
  );
}
