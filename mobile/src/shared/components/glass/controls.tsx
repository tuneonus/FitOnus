import React, { useState } from 'react';
import {
  Pressable,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { useGlassKit } from './glass.styles';
import { PillGradient } from './artwork';

type ButtonProps = {
  title: string;
  onPress?: (() => void) | undefined;
  icon?: LucideIcon | undefined;
  /** primary: amber gradient pill · outline: amber outline · ghost: neutral outline. */
  variant?: 'primary' | 'outline' | 'ghost';
  size?: 'regular' | 'small';
  disabled?: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
};

/** Glass pill button. */
export function GlassButton({
  title,
  onPress,
  icon: Icon,
  variant = 'primary',
  size = 'regular',
  disabled = false,
  accessibilityLabel,
  style,
}: ButtonProps) {
  const { s, u, g } = useGlassKit();
  const color = variant === 'primary' ? g.onAccent : variant === 'outline' ? g.amberText : g.ink;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        s.button,
        size === 'small' && s.buttonSmall,
        variant === 'outline' && s.buttonOutline,
        variant === 'ghost' && s.buttonGhost,
        variant === 'primary' && { overflow: 'hidden' as const },
        disabled && s.disabled,
        pressed && s.pressed,
        style,
      ]}
    >
      {variant === 'primary' ? <PillGradient from={g.amberLight} to={g.orange} /> : null}
      {Icon ? <Icon size={u(size === 'small' ? 13 : 15)} color={color} strokeWidth={2.3} /> : null}
      <Text
        style={[
          s.buttonText,
          variant === 'outline' && s.buttonTextOutline,
          variant === 'ghost' && s.buttonTextGhost,
          size === 'small' && { fontSize: u(11) },
        ]}
        numberOfLines={1}
      >
        {title}
      </Text>
    </Pressable>
  );
}

/** Round frosted icon button (header actions, back), with an optional unread dot. */
export function RoundIconButton({
  icon: Icon,
  label,
  onPress,
  disabled = false,
  dot = false,
}: {
  icon: LucideIcon;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  dot?: boolean;
}) {
  const { s, u, g } = useGlassKit();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [s.round, disabled && s.disabled, pressed && s.pressed]}
    >
      <Icon size={u(15)} color={g.ink} strokeWidth={1.9} />
      {dot ? <View style={s.dot} /> : null}
    </Pressable>
  );
}

/** Pill segmented control; the selected option is an amber gradient pill. */
export function GlassSegmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly (readonly [value: T, label: string])[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  const { s, g } = useGlassKit();
  return (
    <View style={s.segment} accessibilityRole="tablist" accessibilityLabel={label}>
      {options.map(([key, text]) => {
        const active = value === key;
        return (
          <Pressable
            key={key}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => onChange(key)}
            style={s.segmentItem}
          >
            {active ? <PillGradient from={g.amberLight} to={g.orange} /> : null}
            <Text style={[s.segmentText, active && s.segmentTextActive]} numberOfLines={1}>
              {text}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Selectable filter chip (selected = peach). */
export function GlassChip({
  label,
  icon: Icon,
  selected = false,
  onPress,
}: {
  label: string;
  icon?: LucideIcon | undefined;
  selected?: boolean;
  onPress?: () => void;
}) {
  const { s, u, g } = useGlassKit();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [s.chip, selected && s.chipActive, pressed && s.pressed]}
    >
      {Icon ? <Icon size={u(15)} color={selected ? g.peachInk : g.amber} strokeWidth={2.1} /> : null}
      <Text style={[s.chipText, selected && s.chipTextActive]}>{label}</Text>
    </Pressable>
  );
}

export type PillTone = 'neutral' | 'good' | 'warn' | 'accent';

/** Small status / count pill. */
export function GlassPill({
  text,
  tone = 'neutral',
  icon: Icon,
  style,
}: {
  text: string;
  tone?: PillTone;
  icon?: LucideIcon;
  style?: StyleProp<ViewStyle>;
}) {
  const { s, u, g } = useGlassKit();
  const color = tone === 'good' ? g.goodText : tone === 'warn' ? g.warnText : tone === 'accent' ? g.amberText : g.ink;
  const bg = tone === 'good' ? g.goodSoft : tone === 'warn' ? g.warnSoft : tone === 'accent' ? 'rgba(46, 140, 240, 0.18)' : undefined;
  return (
    <View style={[s.pill, bg ? { backgroundColor: bg } : null, style]}>
      {Icon ? <Icon size={u(11)} color={color} strokeWidth={2.4} /> : null}
      <Text style={[s.pillText, { color }]}>{text}</Text>
    </View>
  );
}

/** Glass text input with an optional label, leading icon and error message. */
export function GlassTextField({
  label,
  icon: Icon,
  error,
  trailing,
  ...input
}: TextInputProps & {
  label?: string;
  icon?: LucideIcon;
  error?: string | null | undefined;
  trailing?: React.ReactNode;
}) {
  const { s, u, g } = useGlassKit();
  const [focused, setFocused] = useState(false);
  return (
    <View>
      {label ? <Text style={s.fieldLabel}>{label}</Text> : null}
      <View style={[s.fieldBox, focused && s.fieldBoxFocused, error ? s.fieldBoxError : null]}>
        {Icon ? <Icon size={u(16)} color={focused ? g.amber : g.muted} strokeWidth={2} /> : null}
        <TextInput
          placeholderTextColor={g.muted}
          {...input}
          accessibilityLabel={input.accessibilityLabel ?? label}
          style={[s.fieldInput, input.style]}
          onFocus={(e) => {
            setFocused(true);
            input.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            input.onBlur?.(e);
          }}
        />
        {trailing}
      </View>
      {error ? (
        <Text style={s.fieldError} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </View>
  );
}
