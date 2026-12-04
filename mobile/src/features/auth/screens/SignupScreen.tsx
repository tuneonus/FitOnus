import React, { useRef, useState } from 'react';
import { View, Text, Pressable, Keyboard, type TextInputInstance } from 'react-native';
import { Check } from 'lucide-react-native';
import { useNavigation } from '../../../app/navigation/NavigationContext';
import { Button } from '../../../shared/components/ui/Button';
import { StatusBanner } from '../../../shared/components/ui/StatusBanner';
import { LoginField } from '../components/LoginField';
import { LoginLayout } from '../components/LoginLayout';
import { LoginArrow, LoginGradient } from '../components/login-artwork';
import { PasswordStrength } from '../components/PasswordStrength';
import { authService } from '../services/authService';
import {
  isValidEmail,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '../utils/validation';
import { useLoginTheme } from './login.styles';

/** Account creation on the same glass canvas as Login; the signup flow and its rules are unchanged. */
export function SignupScreen() {
  const { styles, palette: loginPalette } = useLoginTheme();
  const { navigate, reset } = useNavigation();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const nameRef = useRef<TextInputInstance>(null);
  const emailRef = useRef<TextInputInstance>(null);
  const passwordRef = useRef<TextInputInstance>(null);

  const errors = {
    name: !name.trim() ? 'Tell us what to call you.' : undefined,
    email: !isValidEmail(email) ? 'Enter a valid email address.' : undefined,
    password: !password
      ? 'Enter a password.'
      : password.length < PASSWORD_MIN_LENGTH
        ? `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`
        : password.length > PASSWORD_MAX_LENGTH
          ? `Password must be no more than ${PASSWORD_MAX_LENGTH} characters.`
          : !password.trim()
            ? 'Password cannot be only spaces.'
            : undefined,
    terms: !agreed ? 'Please accept the Terms and Privacy Policy.' : undefined,
  };
  const hasErrors = Object.values(errors).some(Boolean);

  const handleSubmit = async () => {
    setSubmitted(true);
    setAuthError(null);
    if (hasErrors) return;

    setLoading(true);
    const res = await authService.signup(name.trim(), email.trim(), password);
    setLoading(false);
    if (res.ok) {
      reset('onboarding');
    } else {
      setAuthError(res.error);
    }
  };

  return (
    <LoginLayout
      compact
      title="Create your"
      accent="account"
      subtitle="Own your fitness. Your data stays yours."
    >
      {authError ? (
        <StatusBanner
          tone="error"
          title="Couldn’t create account"
          body={authError}
          style={styles.banner}
        />
      ) : null}

      <View style={[styles.fields, styles.fieldsCompact]}>
        <LoginField
          ref={nameRef}
          kind="name"
          label="First name"
          placeholder="Enter your name"
          autoCapitalize="words"
          autoComplete="name-given"
          textContentType="givenName"
          editable={!loading}
          value={name}
          onChangeText={setName}
          error={submitted ? errors.name : undefined}
          returnKeyType="next"
          blurOnSubmit={false}
          onSubmitEditing={() => emailRef.current?.focus()}
        />

        <LoginField
          ref={emailRef}
          kind="email"
          label="Email"
          placeholder="name@example.com"
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          textContentType="emailAddress"
          editable={!loading}
          value={email}
          onChangeText={setEmail}
          error={submitted ? errors.email : undefined}
          returnKeyType="next"
          blurOnSubmit={false}
          onSubmitEditing={() => passwordRef.current?.focus()}
        />

        <View>
          <LoginField
            ref={passwordRef}
            kind="password"
            label="Password"
            placeholder="Create a password"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="new-password"
            textContentType="newPassword"
            editable={!loading}
            value={password}
            onChangeText={setPassword}
            error={submitted ? errors.password : undefined}
            returnKeyType="done"
            onSubmitEditing={() => Keyboard.dismiss()}
          />
          <PasswordStrength password={password} />
        </View>
      </View>

      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: agreed }}
        onPress={() => setAgreed(!agreed)}
        style={({ pressed }) => [
          styles.consent,
          pressed && styles.pressed,
        ]}
      >
        <View
          style={[
            styles.checkbox,
            submitted && errors.terms ? styles.checkboxInvalid : null,
            agreed && styles.checkboxOn,
          ]}
        >
          {agreed ? <Check size={12} color={loginPalette.onAccent} strokeWidth={3} /> : null}
        </View>
        <Text style={styles.consentText}>
          I agree to FitOnus processing my health data to provide personalized coaching per the
          Terms & Privacy Policy.
        </Text>
      </Pressable>
      {submitted && errors.terms ? (
        <Text accessibilityLiveRegion="polite" style={styles.fieldError}>
          {errors.terms}
        </Text>
      ) : null}

      <View style={[styles.loginButtonWrap, styles.loginButtonWrapCompact]}>
        <View pointerEvents="none" style={styles.buttonFill}>
          <LoginGradient variant="button" />
        </View>
        <Button
          title={loading ? 'Creating account…' : 'Create account'}
          size="md"
          fullWidth
          iconRight={LoginArrow}
          loading={loading}
          onPress={handleSubmit}
          style={styles.loginButton}
          textStyle={styles.loginButtonText}
        />
      </View>
      <View style={[styles.signup, styles.signupCompact]}>
        <Text style={styles.signupText}>Already have an account?</Text>
        <Pressable
          accessibilityRole="link"
          accessibilityLabel="Log in"
          onPress={() => navigate('login')}
          style={({ pressed }) => [styles.signupLink, pressed && styles.pressed]}
        >
          <Text style={[styles.linkText, styles.underlined]}>Log in</Text>
        </Pressable>
      </View>
    </LoginLayout>
  );
}
