import React from 'react';
import { ActivityIndicator, Text, View, type DimensionValue, type StyleProp, type ViewStyle } from 'react-native';
import { CircleAlert, type LucideIcon } from 'lucide-react-native';
import { useGlassKit } from './glass.styles';
import { GlassButton } from './controls';

/** Spinner with an optional message, for a card or section that is loading. */
export function GlassLoading({ message }: { message?: string }) {
  const { s, g } = useGlassKit();
  return (
    <View style={s.state} accessibilityRole="progressbar" accessibilityLabel={message ?? 'Loading'}>
      <ActivityIndicator color={g.amber} />
      {message ? <Text style={s.stateBody}>{message}</Text> : null}
    </View>
  );
}

/** A placeholder block while content loads. */
export function GlassSkeleton({
  width = '100%',
  height,
  style,
}: {
  width?: DimensionValue;
  height: number;
  style?: StyleProp<ViewStyle>;
}) {
  const { s, u } = useGlassKit();
  return <View accessible={false} style={[s.skeleton, { width, height: u(height) }, style]} />;
}

/** Nothing to show yet: icon, title, explanation and an optional action. */
export function GlassEmpty({
  icon: Icon,
  title,
  body,
  actionLabel,
  onAction,
}: {
  icon?: LucideIcon;
  title: string;
  body?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const { s, u, g } = useGlassKit();
  return (
    <View style={s.state}>
      {Icon ? (
        <View style={s.stateIcon}>
          <Icon size={u(20)} color={g.amber} strokeWidth={2} />
        </View>
      ) : null}
      <Text style={s.stateTitle}>{title}</Text>
      {body ? <Text style={s.stateBody}>{body}</Text> : null}
      {actionLabel && onAction ? (
        <GlassButton title={actionLabel} onPress={onAction} variant="outline" size="small" style={s.stateAction} />
      ) : null}
    </View>
  );
}

/** Something failed: explanation and an optional retry. */
export function GlassError({
  title = 'Something went wrong',
  body,
  onRetry,
}: {
  title?: string;
  body?: string;
  onRetry?: () => void;
}) {
  const { s, u, g } = useGlassKit();
  return (
    <View style={s.state} accessibilityLiveRegion="polite">
      <View style={s.stateIcon}>
        <CircleAlert size={u(20)} color={g.isDark ? '#FFADB0' : '#C62828'} strokeWidth={2} />
      </View>
      <Text style={s.stateTitle}>{title}</Text>
      {body ? <Text style={s.stateBody}>{body}</Text> : null}
      {onRetry ? (
        <GlassButton title="Try again" onPress={onRetry} variant="outline" size="small" style={s.stateAction} />
      ) : null}
    </View>
  );
}
