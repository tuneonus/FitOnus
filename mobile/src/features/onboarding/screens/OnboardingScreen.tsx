import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  Keyboard,
  StatusBar,
  Animated,
  AccessibilityInfo,
  BackHandler,
  ActivityIndicator,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, ArrowRight, ShieldCheck } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { Button } from '@/shared/components/ui/Button';
import { Logo } from '@/shared/components/common/Logo';
import { ConfirmDialog } from '@/shared/components/ui/ConfirmDialog';
import { AuthService } from '@/features/auth/services/auth-service';
import { useProfileSetupStore } from '../store/profileSetupStore';
import { onboardingSteps } from '../constants/steps';
import { useAuthStore } from '@/features/auth/stores/auth-store';
import {
  useSaveOnboardingStep,
  useCompleteOnboarding,
  useProfile,
} from '@/features/profile/hooks/use-profile';
import { AboutYouStep, BodyGoalStep, TrainingStep } from '../components/OnboardingSteps';
import {
  canContinueOnboarding,
  getStepPayload,
  onboardingErrorMessage,
  resumeStepIndex,
} from '../utils/onboarding';
import { useTheme } from '@/hooks/use-theme';

/**
 * Three screens: About you, Body & goal, Training (skippable). Each screen is saved as one step; onboarding completes
 * after Training (or its skip), and the remaining preferences are collected later, where they are used.
 */
export function OnboardingScreen() {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const { reset } = useNavigation();
  const [index, setIndex] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(true);
  const [entrance] = useState(() => new Animated.Value(1));
  // Screens fit without scrolling; scrolling turns on only when the content is taller than the space (small phones,
  // large text, or the keyboard open).
  const [viewportHeight, setViewportHeight] = useState(0);
  const [contentHeight, setContentHeight] = useState(0);
  const needsScroll = viewportHeight > 0 && contentHeight > viewportHeight + 1;
  const resumed = useRef(false);
  const interacted = useRef(false);
  const submitting = useRef(false);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const setup = useProfileSetupStore();
  const { mutateAsync: saveStep } = useSaveOnboardingStep();
  const { mutateAsync: completeOnboarding } = useCompleteOnboarding();
  const { data: serverProfile, isLoading: loadingProfile } = useProfile();
  const step = (onboardingSteps[index] ?? onboardingSteps[0])!;
  const last = index === onboardingSteps.length - 1;
  const canContinue = canContinueOnboarding(step.id, setup);
  // The step fields read the store when they mount, so wait for the saved profile before showing them.
  const waitingForProfile = isAuthenticated && loadingProfile;

  useEffect(() => {
    if (!serverProfile || resumed.current) return;
    resumed.current = true;
    if (interacted.current) return;
    setIndex(resumeStepIndex(serverProfile));
  }, [serverProfile]);

  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (active) setReduceMotion(enabled);
    });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (reduceMotion) {
      entrance.setValue(1);
      return;
    }
    entrance.setValue(0);
    const animation = Animated.timing(entrance, {
      toValue: 1,
      duration: 200,
      useNativeDriver: Platform.OS !== 'web',
    });
    animation.start();
    return () => animation.stop();
  }, [step.id, entrance, reduceMotion]);

  // Leaving setup from the first screen: log out (saved answers stay on the account) and go to login, which also
  // links to sign-up. Lets someone who signed up with the wrong account switch without finishing onboarding.
  const leaveSetup = async () => {
    setConfirmLeave(false);
    if (isAuthenticated) await AuthService.logout();
    reset('login');
  };

  const handleBack = () => {
    if (saving) return;
    if (index === 0) {
      setConfirmLeave(true);
      return;
    }
    Keyboard.dismiss();
    interacted.current = true;
    setError('');
    setIndex((current) => Math.max(0, current - 1));
  };

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      handleBack();
      return true;
    });
    return () => subscription.remove();
  });

  const finish = async () => {
    await completeOnboarding();
    useAuthStore.getState().updateUser({ onboardingCompleted: true });
  };

  const handleNext = async (skip = false) => {
    if (submitting.current || (!skip && !canContinue)) return;
    submitting.current = true;
    interacted.current = true;
    Keyboard.dismiss();
    setSaving(true);
    setError('');
    try {
      if (isAuthenticated) {
        // A skipped Training screen saves nothing: its fields stay empty instead of holding guessed defaults.
        if (!skip) {
          await saveStep({ step: step.id, data: getStepPayload(step.id, useProfileSetupStore.getState()) });
        }
        if (last) await finish();
      }
      if (last) reset('home');
      else setIndex((current) => Math.min(current + 1, onboardingSteps.length - 1));
    } catch (err) {
      setError(
        onboardingErrorMessage(
          err,
          last
            ? 'Your setup couldn’t be finished. Check your connection and try again.'
            : 'Your answers couldn’t be saved. Check your connection and try again.',
        ),
      );
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  const renderStep = () => {
    switch (step.id) {
      case 'about':
        return <AboutYouStep />;
      case 'bodyGoal':
        return <BodyGoalStep />;
      case 'training':
        return <TrainingStep />;
    }
  };

  return (
    <KeyboardAvoidingView
      style={[styles.root, { backgroundColor: colors.bg }]}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />
      <View style={[styles.header, { paddingTop: Math.max(insets.top, 12) }]}>
        <View style={styles.topBar}>
          <View style={styles.headerSide}>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={index === 0 ? 'Leave setup and log in with another account' : 'Previous step'}
              disabled={saving}
              onPress={handleBack}
              style={[styles.backButton, { backgroundColor: colors.surface, borderColor: colors.line }]}
            >
              <ChevronLeft size={22} color={colors.ink} />
            </TouchableOpacity>
          </View>
          <Logo size={30} withWordmark />
          <View style={styles.headerSide} />
        </View>
        <View style={styles.progressArea}>
          <View style={styles.progressMeta}>
            <Text style={[styles.sectionLabel, { color: colors.ink }]}>{step.label}</Text>
            <Text
              style={[styles.stepCount, { color: colors.muted }]}
              accessibilityLabel={`Step ${index + 1} of ${onboardingSteps.length}`}
            >
              Step {index + 1} of {onboardingSteps.length}
            </Text>
          </View>
          <View
            accessibilityRole="progressbar"
            accessibilityValue={{ min: 1, max: onboardingSteps.length, now: index + 1 }}
            accessibilityLabel="Setup progress"
            style={styles.progressTrack}
          >
            {onboardingSteps.map((item, position) => (
              <View key={item.id} style={[styles.progressSegment, { backgroundColor: colors.line }]}>
                {position <= index && (
                  <View style={[styles.progressFill, { backgroundColor: colors.accentStrong }]} />
                )}
              </View>
            ))}
          </View>
        </View>
      </View>
      <ScrollView
        key={step.id}
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        scrollEnabled={needsScroll}
        bounces={needsScroll}
        overScrollMode={needsScroll ? 'auto' : 'never'}
        onLayout={(event) => setViewportHeight(event.nativeEvent.layout.height)}
        onContentSizeChange={(_, height) => setContentHeight(height)}
      >
        <Animated.View
          pointerEvents={saving ? 'none' : 'auto'}
          style={[
            styles.content,
            {
              opacity: entrance,
              transform: [
                { translateY: entrance.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) },
              ],
            },
          ]}
        >
          {step.skippable && (
            <Text style={[styles.optionalLabel, { color: colors.accentStrong }]}>OPTIONAL</Text>
          )}
          <Text accessibilityRole="header" style={[styles.title, { color: colors.ink }]}>
            {step.title}
          </Text>
          <Text style={[styles.subtitle, { color: colors.muted }]}>{step.subtitle}</Text>
          <View style={styles.stepBody}>
            {waitingForProfile ? (
              <ActivityIndicator
                accessibilityLabel="Loading your profile"
                color={colors.accentStrong}
                style={styles.loading}
              />
            ) : (
              renderStep()
            )}
          </View>
        </Animated.View>
      </ScrollView>
      <View
        style={[
          styles.footer,
          {
            backgroundColor: colors.bg,
            borderColor: colors.line,
            paddingBottom: Math.max(insets.bottom, 16),
          },
        ]}
      >
        <View style={styles.footerContent}>
          {error ? (
            <Text accessibilityRole="alert" style={[styles.error, { color: colors.bad }]}>
              {error}
            </Text>
          ) : (
            <View style={styles.footerHint}>
              <ShieldCheck size={14} color={colors.muted} />
              <Text style={[styles.hint, { color: colors.muted }]}>{step.hint}</Text>
            </View>
          )}
          <Button
            title={last ? 'Finish setup' : 'Continue'}
            size="lg"
            fullWidth
            iconRight={ArrowRight}
            loading={saving}
            disabled={!canContinue || waitingForProfile}
            onPress={() => void handleNext()}
          />
          {step.skippable && (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityHint="Finishes setup without training preferences. You can add them later."
              disabled={saving || waitingForProfile}
              onPress={() => void handleNext(true)}
              style={styles.skipButton}
            >
              <Text style={[styles.skipText, { color: colors.muted }]}>Skip for now</Text>
            </TouchableOpacity>
          )}
          {index === 0 && (
            <TouchableOpacity
              accessibilityRole="button"
              disabled={saving}
              hitSlop={8}
              onPress={() => setConfirmLeave(true)}
              style={styles.accountLink}
            >
              <Text style={[styles.accountText, { color: colors.muted }]}>
                Not you?{' '}
                <Text style={{ color: colors.accentStrong }}>Log in with another account</Text>
              </Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
      <ConfirmDialog
        open={confirmLeave}
        title="Use another account?"
        message="You’ll be logged out. Answers you’ve saved stay on this account, and you can finish setup next time you log in. From the login screen you can also create a new account."
        confirmLabel="Log out"
        onCancel={() => setConfirmLeave(false)}
        onConfirm={() => void leaveSetup()}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { width: '100%', maxWidth: 528, alignSelf: 'center', paddingHorizontal: 24 },
  topBar: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  headerSide: { width: 52 },
  backButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  skipButton: { minHeight: 44, alignSelf: 'center', paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center' },
  skipText: { fontSize: 14, fontWeight: '600' },
  accountLink: { alignSelf: 'center', minHeight: 28, justifyContent: 'center', paddingHorizontal: 12 },
  accountText: { fontSize: 12.5, fontWeight: '500', textAlign: 'center' },
  progressArea: { paddingTop: 12, paddingBottom: 10 },
  progressMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    marginBottom: 12,
  },
  sectionLabel: { fontSize: 12, fontWeight: '600' },
  stepCount: { fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
  progressTrack: { flexDirection: 'row', gap: 6 },
  progressSegment: { flex: 1, height: 4, borderRadius: 4, overflow: 'hidden' },
  progressFill: { height: '100%', width: '100%', borderRadius: 4 },
  scroll: { flex: 1 },
  scrollContent: { flexGrow: 1, paddingHorizontal: 24, paddingTop: 8, paddingBottom: 20 },
  content: { width: '100%', maxWidth: 480, alignSelf: 'center' },
  optionalLabel: { fontSize: 10, letterSpacing: 1.3, fontWeight: '700', marginBottom: 8 },
  title: { fontSize: 27, lineHeight: 33, fontWeight: '700', letterSpacing: -0.9 },
  subtitle: { fontSize: 14, lineHeight: 21, marginTop: 6 },
  stepBody: { marginTop: 22 },
  loading: { marginTop: 24 },
  footer: { borderTopWidth: 1, paddingHorizontal: 24, paddingTop: 14 },
  footerContent: { width: '100%', maxWidth: 480, alignSelf: 'center', gap: 12 },
  footerHint: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  hint: { fontSize: 11, lineHeight: 16, textAlign: 'center', flexShrink: 1 },
  error: { fontSize: 12, lineHeight: 18, textAlign: 'center' },
});
