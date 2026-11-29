import React, { useCallback } from 'react';
import {
  View,
  Text,
  Pressable,
  ScrollView,
  StyleSheet,
  StatusBar,
  ViewStyle,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft } from 'lucide-react-native';
import { useNavigation } from '../../../app/navigation/NavigationContext';
import { useTheme } from '@/hooks/use-theme';
import { premium } from '@/shared/theme/premium';
import { useGlass } from '@/shared/theme/use-glass';
import { BrandMark } from '@/shared/components/glass/layout';
import { useGlassKit } from '@/shared/components/glass/glass.styles';

export type ScreenProps = {
  title?: string;
  largeTitle?: string;
  subtitle?: string;
  /** Small uppercase kicker above a large page title. */
  eyebrow?: string;
  showBack?: boolean;
  onBack?: () => void;
  headerLeft?: React.ReactNode;
  headerRight?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
  contentContainerStyle?: ViewStyle;
  tone?: 'default' | 'hero';
  scrollable?: boolean;
  refreshControl?: React.ReactElement;
  keyboardAvoiding?: boolean;
};

export function Screen({
  title,
  largeTitle,
  subtitle,
  eyebrow,
  showBack,
  onBack,
  headerLeft,
  headerRight,
  footer,
  children,
  contentContainerStyle,
  tone = 'default',
  scrollable = true,
  refreshControl,
  keyboardAvoiding = false,
}: ScreenProps) {
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useTheme();
  const g = useGlass();
  const kit = useGlassKit();
  const { canGoBack, goBack, isTabRoot, route } = useNavigation();

  const isHero = tone === 'hero';
  const isTabScreen = ['home', 'activity', 'workouts', 'coach', 'progress', 'profile'].includes(route?.name);
  const hasBottomNav = isTabRoot || isTabScreen;
  const backVisible = showBack ?? (canGoBack && !isTabRoot && !isTabScreen);

  const bgColor = isHero ? colors.hero : colors.bg;
  const textColor = isHero ? colors.heroInk : colors.ink;
  const mutedTextColor = isHero ? colors.heroMuted : colors.muted;

  const contentBottomPadding = footer
    ? 24
    : hasBottomNav
      ? Math.max(insets.bottom, 12) + 96
      : Math.max(insets.bottom + 20, 36);

  const footerBottomPadding = hasBottomNav
    ? Math.max(insets.bottom, 12) + 84
    : Math.max(insets.bottom, 16);

  const handleBack = useCallback(() => {
    try {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    } catch {}
    if (onBack) {
      onBack();
    } else {
      goBack();
    }
  }, [onBack, goBack]);

  const bodyContent = (
    <>
      {scrollable ? (
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[
            styles.scrollContent,
            { paddingBottom: contentBottomPadding },
            contentContainerStyle,
          ]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          refreshControl={refreshControl}
        >
          {children}
        </ScrollView>
      ) : (
        <View
          style={[
            styles.fixedContent,
            { paddingBottom: contentBottomPadding },
            contentContainerStyle,
          ]}
        >
          {children}
        </View>
      )}

      {footer && (
        <View
          style={[
            styles.footerContainer,
            {
              borderColor: isHero ? 'rgba(244, 244, 238, 0.1)' : colors.line,
              backgroundColor: bgColor,
              paddingBottom: footerBottomPadding,
            },
          ]}
        >
          {footer}
        </View>
      )}
    </>
  );

  // Glass header (the approved Training layout): back button and FitOnus brand row with the screen's actions,
  // then the large title, eyebrow and subtitle. FeatureScreen draws its own title inside the content.
  const pageTitle = largeTitle ?? title;
  const showTopRow = Boolean(backVisible || headerLeft || headerRight || pageTitle);

  return (
    <View style={[styles.root, { backgroundColor: bgColor }]}>
      <StatusBar barStyle={isHero || isDark ? 'light-content' : 'dark-content'} />

      <View
        style={[
          styles.headerContainer,
          { paddingTop: insets.top + kit.u(2), paddingLeft: kit.u(18), paddingRight: kit.u(16) },
        ]}
      >
        {showTopRow ? (
          <View style={kit.s.topRow}>
            {backVisible ? (
              <Pressable
                onPress={handleBack}
                accessibilityRole="button"
                accessibilityLabel="Go back"
                style={({ pressed }) => [
                  kit.s.round,
                  isHero && { backgroundColor: 'rgba(244, 244, 238, 0.1)', borderColor: 'transparent' },
                  pressed && { opacity: 0.7, transform: [{ scale: 0.95 }] },
                ]}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <ChevronLeft size={kit.u(17)} color={textColor} strokeWidth={2.2} />
              </Pressable>
            ) : (
              headerLeft
            )}
            {isHero ? null : <BrandMark />}
            {headerRight ? <View style={kit.s.actions}>{headerRight}</View> : null}
          </View>
        ) : null}

        {pageTitle ? (
          <View style={[styles.titleBlock, { paddingTop: kit.u(6), paddingBottom: kit.u(12) }]}>
            {eyebrow ? (
              <Text style={[styles.eyebrow, { color: isHero ? mutedTextColor : g.amberText }]}>{eyebrow}</Text>
            ) : null}
            <Text accessibilityRole="header" style={[kit.s.title, { color: textColor }]} numberOfLines={2}>
              {pageTitle}
            </Text>
            {subtitle ? (
              <Text style={[kit.s.subtitle, { color: mutedTextColor }]}>{subtitle}</Text>
            ) : null}
          </View>
        ) : (
          <View style={{ height: kit.u(8) }} />
        )}
      </View>

      {keyboardAvoiding || Boolean(footer) ? (
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.keyboardAvoid}
        >
          {bodyContent}
        </KeyboardAvoidingView>
      ) : (
        bodyContent
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  keyboardAvoid: {
    flex: 1,
  },
  headerContainer: {
    zIndex: 10,
    width: '100%',
    maxWidth: premium.layout.maxWidth + premium.layout.gutter * 2 + 8,
    alignSelf: 'center',
  },
  titleBlock: {},
  eyebrow: {
    ...premium.type.eyebrow,
    textTransform: 'uppercase',
    marginBottom: 4,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    width: '100%',
    maxWidth: premium.layout.maxWidth + premium.layout.gutter * 2,
    alignSelf: 'center',
    paddingHorizontal: premium.layout.gutter,
    paddingTop: 4,
  },
  fixedContent: {
    flex: 1,
    width: '100%',
    maxWidth: premium.layout.maxWidth + premium.layout.gutter * 2,
    alignSelf: 'center',
    paddingHorizontal: premium.layout.gutter,
    paddingTop: 4,
  },
  footerContainer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: premium.layout.gutter,
    paddingTop: 12,
  },
});
