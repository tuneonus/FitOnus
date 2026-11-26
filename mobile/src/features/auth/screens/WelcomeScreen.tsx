import React, { useRef } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, useWindowDimensions, StatusBar } from 'react-native';
import { BlurTargetView, BlurView } from 'expo-blur';
import { Image } from 'expo-image';
import {
  Apple,
  ArrowRight,
  ChartNoAxesColumnIncreasing,
  Dumbbell,
  Flower2,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useNavigation } from '@/app/navigation/NavigationContext';
import { Button } from '@/shared/components/ui/Button';
import { LEGAL_URLS } from '@/shared/constants/legalUrls';
import { openUrl } from '@/shared/utils/openUrl';

import { WelcomeBrand, WelcomeGradient, WelcomeSweep } from '../components/welcome-artwork';
import { useWelcomeTheme } from './welcome.styles';

const pillars = [
  { icon: Dumbbell, label: 'Workout' },
  { icon: Apple, label: 'Nutrition' },
  { icon: Flower2, label: 'Wellness' },
  { icon: ChartNoAxesColumnIncreasing, label: 'Progress' },
] as const;

function WelcomeFeatures({
  blurTarget,
  expanded,
}: {
  blurTarget: React.RefObject<React.ComponentRef<typeof View> | null>;
  expanded: boolean;
}) {
  const { styles, palette: welcomePalette } = useWelcomeTheme();
  return (
    <View style={styles.pillars}>
      {pillars.map(({ icon: Icon, label }) => (
        <View key={label} style={[styles.pillar, expanded && styles.pillarExpanded]}>
          <BlurView
            pointerEvents="none"
            blurTarget={blurTarget}
            blurMethod="dimezisBlurViewSdk31Plus"
            intensity={24}
            tint="dark"
            style={StyleSheet.absoluteFill}
          />
          <WelcomeGradient variant="glass" />
          <View style={styles.pillarContent}>
            <Icon size={28} color={welcomePalette.amber} strokeWidth={1.8} aria-hidden />
            <Text style={styles.pillarText}>{label}</Text>
          </View>
        </View>
      ))}
    </View>
  );
}

function WelcomeArrow({ size = 22 }: { size?: number }) {
  const { styles, palette: welcomePalette } = useWelcomeTheme();
  return <ArrowRight size={size} color={welcomePalette.navy} strokeWidth={2} aria-hidden />;
}

function WelcomeActions() {
  const { styles, palette: welcomePalette } = useWelcomeTheme();
  const { navigate } = useNavigation();
  return (
    <View style={styles.actions}>
      <View style={styles.primaryGlow}>
        <View pointerEvents="none" style={styles.primaryFill}>
          <WelcomeGradient variant="amber" />
        </View>
        <Button
          title="Get Started"
          size="lg"
          fullWidth
          iconRight={WelcomeArrow}
          onPress={() => navigate('signup')}
          style={styles.primaryButton}
          textStyle={styles.primaryButtonText}
        />
      </View>
      <Button
        title="I already have an account"
        variant="outline"
        size="lg"
        fullWidth
        onPress={() => navigate('login')}
        style={styles.secondaryButton}
        textStyle={styles.secondaryButtonText}
      />
    </View>
  );
}

function WelcomeLegal() {
  const { styles, palette: welcomePalette } = useWelcomeTheme();
  return (
    <View style={styles.legal}>
      <Text style={styles.legalText}>By continuing, you agree to our</Text>
      <View style={styles.legalLinks}>
        <Pressable
          accessibilityRole="link"
          style={styles.legalLinkTarget}
          onPress={() => void openUrl(LEGAL_URLS.terms)}
        >
          <Text style={styles.legalLink}>Terms</Text>
        </Pressable>
        <Text style={styles.legalText}>and</Text>
        <Pressable
          accessibilityRole="link"
          style={styles.legalLinkTarget}
          onPress={() => void openUrl(LEGAL_URLS.privacy)}
        >
          <Text style={styles.legalLink}>Privacy Policy</Text>
        </Pressable>
      </View>
    </View>
  );
}

function WelcomeBackdrop({
  blurTarget,
  top,
  height,
}: {
  blurTarget: React.RefObject<React.ComponentRef<typeof View> | null>;
  top: number;
  height: number;
}) {
  const { styles, palette: welcomePalette } = useWelcomeTheme();
  return (
    <BlurTargetView ref={blurTarget} pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={[styles.photoWrap, { top, height }]}>
        <Image
          source={require('../../../../assets/images/welcome-balance.png')}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          accessible={false}
        />
        <WelcomeGradient variant="photo" />
      </View>
      <WelcomeSweep />
    </BlurTargetView>
  );
}

function WelcomeIntroduction({ compact }: { compact: boolean }) {
  const { styles, palette: welcomePalette } = useWelcomeTheme();
  return (
    <View style={styles.introduction}>
      <Text accessibilityRole="header" style={[styles.headline, compact && styles.headlineCompact]}>
        Fitness & Wellness{'\n'}
        <Text style={styles.headlineAccent}>in Balance.</Text>
      </Text>
      <View style={styles.divider} />
      <Text style={styles.subheadline}>
        Workouts, nutrition and progress in one place — with an AI coach that guides you in plain
        language.
      </Text>
    </View>
  );
}

/** The public entry screen; authentication and navigation stay in the existing flow. */
export function WelcomeScreen() {
  const { styles, palette: welcomePalette } = useWelcomeTheme();
  const insets = useSafeAreaInsets();
  const { height, width, fontScale } = useWindowDimensions();
  const blurTarget = useRef<React.ComponentRef<typeof View> | null>(null);
  const heroHeight = Math.min(260, Math.max(144, (height - insets.top - insets.bottom) * 0.26));
  const gutter = width < 360 ? 18 : 24;

  return (
    <View style={styles.container}>
      <StatusBar barStyle={welcomePalette.statusBar} />
      <ScrollView
        bounces={false}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
      >
        <View style={styles.stage}>
          <WelcomeBackdrop
            blurTarget={blurTarget}
            top={insets.top + Math.max(54, 59 * fontScale - 5)}
            height={heroHeight + 80}
          />
          <View
            style={[
              styles.content,
              {
                paddingTop: insets.top + 12,
                paddingBottom: Math.max(insets.bottom + 16, 28),
                paddingLeft: gutter + insets.left,
                paddingRight: gutter + insets.right,
              },
            ]}
          >
            <WelcomeBrand />
            <View pointerEvents="none" style={{ height: heroHeight }} />
            <WelcomeIntroduction compact={width < 360} />
            <WelcomeFeatures blurTarget={blurTarget} expanded={fontScale > 1.3} />
            <WelcomeActions />
            <WelcomeLegal />
          </View>
        </View>
      </ScrollView>
    </View>
  );
}
