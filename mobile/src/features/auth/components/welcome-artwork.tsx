import React, { useId } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import { useWelcomeTheme, type WelcomePalette } from '../screens/welcome.styles';
import { BRAND } from '../../../shared/constants/brand';

const gradientStopsFor = (welcomePalette: WelcomePalette) => ({
  photo: [
    { offset: '0', color: welcomePalette.navy, opacity: 1 },
    { offset: '0.19', color: welcomePalette.navy, opacity: 0 },
    { offset: '0.65', color: welcomePalette.navy, opacity: 0.08 },
    { offset: '1', color: welcomePalette.navy, opacity: 1 },
  ],
  glass: [
    { offset: '0', color: welcomePalette.glassTop, opacity: 0.13 },
    { offset: '0.5', color: welcomePalette.glassMid, opacity: 0.035 },
    { offset: '1', color: '#7CC8FF', opacity: 0.1 },
  ],
  amber: [
    { offset: '0', color: '#7CC8FF', opacity: 1 },
    { offset: '0.48', color: welcomePalette.amber, opacity: 1 },
    { offset: '1', color: '#3DA9F5', opacity: 1 },
  ],
});

/** Screen-local FitOnus wordmark, keeping the shared app branding untouched. */
export function WelcomeBrand() {
  const { styles, palette: welcomePalette } = useWelcomeTheme();
  return (
    <View
      style={styles.brand}
      accessible
      accessibilityRole="image"
      accessibilityLabel={`${BRAND.productName}. AI Fitness and Wellness.`}
    >
      <Svg width={36} height={54} viewBox="0 0 44 64" aria-hidden>
        <Path
          d="M24 1C34 20 24 26 13 37C7 43 7 48 9 51C-6 38 0 26 10 17C19 9 24 7 24 1Z"
          fill={welcomePalette.amber}
        />
        <Path
          d="M34 18C51 37 41 45 27 54C21 58 20 60 21 64C5 53 13 41 24 32C31 26 34 23 34 18Z"
          fill={welcomePalette.white}
        />
      </Svg>
      <View accessible={false} style={styles.wordmarkGroup}>
        <Text style={styles.wordmark}>
          Fit<Text style={styles.wordmarkAccent}>Onus</Text>
        </Text>
        <Text style={styles.tagline}>AI Fitness & Wellness</Text>
      </View>
    </View>
  );
}

/** SVG gradients reuse the installed vector renderer without another native dependency. */
export function WelcomeGradient({ variant }: { variant: 'photo' | 'glass' | 'amber' }) {
  const { styles, palette: welcomePalette } = useWelcomeTheme();
  const id = `welcome-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <Svg
      width="100%"
      height="100%"
      style={StyleSheet.absoluteFill}
      viewBox="0 0 1 1"
      preserveAspectRatio="none"
      pointerEvents="none"
      aria-hidden
    >
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2={variant === 'amber' ? '1' : '0'} y2="1">
          {gradientStopsFor(welcomePalette)[variant].map(({ offset, color, opacity }) => (
            <Stop key={offset} offset={offset} stopColor={color} stopOpacity={opacity} />
          ))}
        </LinearGradient>
      </Defs>
      <Rect width="1" height="1" fill={`url(#${id})`} />
    </Svg>
  );
}

/** A quiet amber sweep echoes the reference below the legal links. */
export function WelcomeSweep() {
  const { styles, palette: welcomePalette } = useWelcomeTheme();
  return (
    <Svg
      width="100%"
      height={92}
      viewBox="0 0 440 92"
      preserveAspectRatio="none"
      style={styles.sweep}
      aria-hidden
    >
      <Path
        d="M0 91C212 89 357 69 440 8V35C330 83 181 92 0 91Z"
        fill={welcomePalette.amber}
        opacity={0.8}
      />
    </Svg>
  );
}
