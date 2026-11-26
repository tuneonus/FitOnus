import React, { useRef, useState } from 'react';

import { View, Text, Pressable, Keyboard, type TextInputInstance } from 'react-native';
import { ArrowRight } from 'lucide-react-native';
import { useNavigation } from '../../../app/navigation/NavigationContext';
import { Button } from '../../../shared/components/ui/Button';
import { StatusBanner } from '../../../shared/components/ui/StatusBanner';
import { LoginField } from '../components/LoginField';
import { LoginLayout } from '../components/LoginLayout';
import { LoginGradient } from '../components/login-artwork';
import { authService } from '../services/authService';
import { isValidEmail } from '../utils/validation';
import { profileApi } from '@/features/profile/api/profile-api';
import { useLoginTheme } from './login.styles';

function LoginArrow({ size = 22 }: { size?: number }) {
  const { styles, palette: loginPalette } = useLoginTheme();
  return <ArrowRight size={size} color={loginPalette.navy} aria-hidden />;
}

/** Reference-inspired presentation of the existing email/password authentication flow. */
export function LoginScreen() {
  const { styles, palette: loginPalette } = useLoginTheme();
  const { navigate, reset } = useNavigation();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
  const [authError, setAuthError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failures, setFailures] = useState(0);

  const emailRef = useRef<TextInputInstance>(null);
  const passwordRef = useRef<TextInputInstance>(null);

  const handleSubmit = async () => {
    const nextErrors: typeof errors = {};
    if (!isValidEmail(email)) nextErrors.email = 'Enter a valid email address.';
    if (!password) nextErrors.password = 'Enter your password.';
    setErrors(nextErrors);
    setAuthError(null);

    if (Object.keys(nextErrors).length > 0) return;

    setLoading(true);
    const res = await authService.login(email.trim(), password);
    setLoading(false);

    if (res.ok) {
      try {
        const p = await profileApi.getProfile();
        if (p?.onboardingCompleted) {
          return reset('home');
        }
      } catch {
        // Fallback to onboarding if profile check fails
      }
      return reset('onboarding');
    }

    if (failures + 1 >= 3) {
      setFailures(0);
      return navigate('authError', { reason: 'locked' });
    }

    const nextFailures = failures + 1;
    setFailures(nextFailures);
    setAuthError(
      `${res.error} ${3 - nextFailures} attempt${3 - nextFailures === 1 ? '' : 's'} left.`,
    );
  };

  return (
    <LoginLayout>
      {authError ? (
        <StatusBanner
          tone="error"
          title="Couldn’t log you in"
          body={authError}
          style={styles.banner}
        />
      ) : null}

      <View style={styles.fields}>
        <LoginField
          ref={emailRef}
          kind="email"
          label="Email"
          placeholder="name@example.com"
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          textContentType="username"
          editable={!loading}
          value={email}
          onChangeText={setEmail}
          error={errors.email}
          returnKeyType="next"
          blurOnSubmit={false}
          onSubmitEditing={() => passwordRef.current?.focus()}
        />

        <LoginField
          ref={passwordRef}
          kind="password"
          label="Password"
          placeholder="Enter password"
          value={password}
          onChangeText={setPassword}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="current-password"
          textContentType="password"
          editable={!loading}
          error={errors.password}
          returnKeyType="done"
          onSubmitEditing={() => Keyboard.dismiss()}
        />
      </View>

      <Pressable
        accessibilityRole="link"
        accessibilityLabel="Forgot password?"
        onPress={() => navigate('forgotPassword')}
        style={({ pressed }) => [styles.forgotLink, pressed && styles.pressed]}
      >
        <Text style={styles.linkText}>Forgot password?</Text>
      </Pressable>

      <View style={styles.loginButtonWrap}>
        <View pointerEvents="none" style={styles.buttonFill}>
          <LoginGradient variant="button" />
        </View>
        <Button
          title={loading ? 'Logging in…' : 'Log in'}
          size="lg"
          fullWidth
          iconRight={LoginArrow}
          loading={loading}
          onPress={handleSubmit}
          style={styles.loginButton}
          textStyle={styles.loginButtonText}
        />
      </View>
      <View style={styles.signup}>
        <Text style={styles.signupText}>Don’t have an account?</Text>
        <Pressable
          accessibilityRole="link"
          accessibilityLabel="Create one"
          onPress={() => navigate('signup')}
          style={({ pressed }) => [styles.signupLink, pressed && styles.pressed]}
        >
          <Text style={[styles.linkText, styles.underlined]}>Create one</Text>
        </Pressable>
      </View>
    </LoginLayout>
  );
}
