import React, { useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Check } from 'lucide-react-native';
import { useNavigation, useRouteParams } from '../../../app/navigation/NavigationContext';
import { Screen } from '../../../shared/components/ui/Screen';
import { Button } from '../../../shared/components/ui/Button';
import { TextField } from '../../../shared/components/ui/TextField';
import { StatusBanner } from '../../../shared/components/ui/StatusBanner';
import { PasswordField } from '../components/PasswordField';
import { PasswordStrength } from '../components/PasswordStrength';
import { authService } from '../services/authService';
import {
  isValidEmail,
  isValidOtp,
  OTP_LENGTH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  sanitizeOtp,
} from '../utils/validation';
import { useTheme } from '@/hooks/use-theme';
import { AuthHeader } from '../components/AuthHeader';

export function ResetPasswordScreen() {
  const { colors } = useTheme();
  const { reset } = useNavigation();
  const params = useRouteParams<{ email?: string }>();

  const [email, setEmail] = useState(params.email ?? '');
  const [otp, setOtp] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [verified, setVerified] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  const emailInvalid = !isValidEmail(email);
  const otpInvalid = !isValidOtp(otp);
  const weak =
    password.length < PASSWORD_MIN_LENGTH ||
    password.length > PASSWORD_MAX_LENGTH ||
    !password.trim();
  const mismatch = confirm !== password;

  // Step 1: confirm the e-mailed code. The server keeps it valid until the password is set.
  const handleVerify = async () => {
    setSubmitted(true);
    setApiError(null);
    if (emailInvalid || otpInvalid) return;
    setLoading(true);
    const result = await authService.verifyResetCode({ email: email.trim(), otp });
    setLoading(false);
    if (!result.ok) {
      setApiError(result.error);
      return;
    }
    setSubmitted(false);
    setVerified(true);
  };

  const handleSubmit = async () => {
    setSubmitted(true);
    setApiError(null);
    if (emailInvalid || otpInvalid || weak || mismatch) return;

    setLoading(true);
    const result = await authService.resetPassword({
      email: email.trim(),
      otp,
      newPassword: password,
    });
    setLoading(false);

    if (!result.ok) {
      setApiError(result.error);
      // The code was used up or expired meanwhile: go back to the code step.
      setVerified(false);
      setOtp('');
      return;
    }

    reset('authSuccess');
  };

  return (
    <Screen showBack={true} keyboardAvoiding={true}>
      <View style={styles.content}>
        <AuthHeader
          title={verified ? 'Choose a new password' : 'Enter verification code'}
          subtitle={
            verified
              ? 'You’ll use it to log in on all your devices.'
              : 'Enter the 6-digit code we emailed you.'
          }
        />

        {verified ? (
          <View style={[styles.verifiedPill, { backgroundColor: colors.accentSoft }]}>
            <Check size={16} color={colors.accentStrong} strokeWidth={2.6} />
            <Text style={[styles.verifiedText, { color: colors.accentStrong }]}>Code verified</Text>
          </View>
        ) : null}

        {apiError ? (
          <View style={styles.bannerWrap}>
            <StatusBanner tone="error" title="Password reset failed" body={apiError} />
          </View>
        ) : null}

        <View style={styles.inputsSection}>
          {!verified && !params.email ? (
            <TextField
              label="Email"
              placeholder="name@example.com"
              keyboardType="email-address"
              autoCapitalize="none"
              value={email}
              onChangeText={(t) => {
                setEmail(t);
                setApiError(null);
              }}
              error={submitted && emailInvalid ? 'Enter the email you signed up with.' : undefined}
            />
          ) : null}

          {!verified ? (
            <TextField
              label="6-digit code"
              placeholder="123456"
              hint="Enter the code we emailed you. It expires in 5 minutes."
              keyboardType="number-pad"
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={OTP_LENGTH}
              textContentType="oneTimeCode"
              autoComplete="one-time-code"
              value={otp}
              onChangeText={(t) => {
                setOtp(sanitizeOtp(t));
                setApiError(null);
              }}
              error={
                submitted && otpInvalid ? 'Enter the 6-digit code from your email.' : undefined
              }
            />
          ) : null}

          {verified ? (
            <>
              <View>
                <PasswordField
                  label="New password"
                  value={password}
                  onChange={(p) => {
                    setPassword(p);
                    setApiError(null);
                  }}
                  error={
                    submitted && weak
                      ? `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`
                      : undefined
                  }
                />
                <PasswordStrength password={password} />
              </View>

              <PasswordField
                label="Confirm password"
                value={confirm}
                onChange={(c) => {
                  setConfirm(c);
                  setApiError(null);
                }}
                error={submitted && mismatch ? 'Passwords don’t match.' : undefined}
              />
            </>
          ) : null}
        </View>

        <Button
          title={
            verified
              ? loading
                ? 'Updating…'
                : 'Update password'
              : loading
                ? 'Verifying…'
                : 'Verify code'
          }
          size="lg"
          fullWidth
          loading={loading}
          onPress={verified ? handleSubmit : handleVerify}
          style={styles.submitButton}
        />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingTop: 8,
  },
  verifiedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 16,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  verifiedText: {
    fontSize: 13,
    fontWeight: '600',
  },
  bannerWrap: {
    marginTop: 16,
  },
  inputsSection: {
    marginTop: 24,
    gap: 16,
  },
  submitButton: {
    marginTop: 28,
  },
});
