import React, { useState } from 'react';
import {
  View,
  Text,
  TextInput,
  Pressable,
  type TextInputProps,
  type TextInputInstance,
} from 'react-native';
import { Eye, EyeOff, LockKeyhole, Mail, UserRound } from 'lucide-react-native';

import { useLoginTheme } from '../screens/login.styles';

type LoginFieldProps = Omit<TextInputProps, 'style'> & {
  label: string;
  kind: 'name' | 'email' | 'password';
  error?: string | undefined;
};

/**
 * Login / Register glass input; forwards the native ref and keeps password visibility accessible.
 * One size on both screens, so the two forms read as the same design.
 */
export const LoginField = React.forwardRef<TextInputInstance, LoginFieldProps>(
  ({ label, kind, error, onFocus, onBlur, ...inputProps }, ref) => {
    const { styles, palette: loginPalette } = useLoginTheme();
    const [focused, setFocused] = useState(false);
    const [visible, setVisible] = useState(false);
    const isPassword = kind === 'password';
    const LabelIcon = isPassword ? LockKeyhole : kind === 'name' ? UserRound : Mail;
    const VisibilityIcon = visible ? EyeOff : Eye;
    return (
      <View>
        <View style={styles.fieldLabelRow}>
          <LabelIcon size={19} color={loginPalette.amber} aria-hidden />
          <Text style={styles.fieldLabel}>{label}</Text>
        </View>
        <View
          style={[
            styles.inputSurface,
            focused && styles.inputFocused,
            Boolean(error) && styles.inputInvalid,
          ]}
        >
          <TextInput
            {...inputProps}
            ref={ref}
            style={styles.input}
            accessibilityLabel={label}
            accessibilityState={{ disabled: inputProps.editable === false }}
            aria-invalid={Boolean(error)}
            placeholderTextColor={loginPalette.muted}
            selectionColor={loginPalette.amber}
            secureTextEntry={isPassword && !visible}
            onFocus={(event) => {
              setFocused(true);
              onFocus?.(event);
            }}
            onBlur={(event) => {
              setFocused(false);
              onBlur?.(event);
            }}
          />
          {isPassword ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={visible ? 'Hide password' : 'Show password'}
              onPress={() => setVisible((value) => !value)}
              style={({ pressed }) => [styles.eye, pressed && styles.pressed]}
            >
              <VisibilityIcon size={22} color={loginPalette.muted} aria-hidden />
            </Pressable>
          ) : null}
        </View>
        {error ? (
          <Text accessibilityLiveRegion="polite" style={styles.fieldError}>
            {error}
          </Text>
        ) : null}
      </View>
    );
  },
);
LoginField.displayName = 'LoginField';
