import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Easing, View, Text, TextInput, Pressable, type TextInputInstance } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { ArrowUp, Check, Mic, Sparkles, Square, X } from 'lucide-react-native';
import { PillGradient } from '@/shared/components/glass';
import { formatRecordingClock } from '@/features/nutrition/utils/voice-recording-limit';
import { useCoachStyles } from '../screens/coach.styles';
import { useDictation } from '../hooks/useDictation';
import { useIsScreenFocused } from '@/app/navigation/StackPage';
import { LiveRunnerBorder, LiveRunnerSurface } from '@/shared/components/ui/LiveRunnerBorder';

type ComposerProps = {
  onSend: (text: string) => void;
  disabled?: boolean;
  streaming?: boolean;
  onStop?: () => void;
};

function RecordingDot({ color, size }: { color: string; size: number }) {
  const reducedMotion = useReducedMotion();
  const [opacity] = useState(() => new Animated.Value(1));
  useEffect(() => {
    if (reducedMotion) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.25, duration: 600, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 1, duration: 600, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [opacity, reducedMotion]);
  return (
    <Animated.View
      style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color, opacity }}
    />
  );
}

export function Composer({ onSend, disabled, streaming, onStop }: ComposerProps) {
  const { s, u, g: p } = useCoachStyles();
  const [value, setValue] = useState('');
  const inputRef = useRef<TextInputInstance>(null);
  const dictation = useDictation((text) => {
    // Dictated text lands in the box for review; nothing is sent until the member taps send.
    setValue((prev) => (prev.trim() ? `${prev.trimEnd()} ${text}` : text));
    inputRef.current?.focus();
  });

  const submit = () => {
    if (!value.trim() || disabled) return;
    onSend(value);
    setValue('');
  };
  const recording = dictation.phase === 'recording';
  const transcribing = dictation.phase === 'transcribing';
  const canSend = value.trim().length > 0 && !disabled && !transcribing;
  const stopping = Boolean(streaming && onStop);
  // TuneStack's live runner around the empty message box: an invitation to ask. It goes once the member types,
  // records, or is blocked by a limit, and pauses while another page covers the Coach tab.
  const focused = useIsScreenFocused();
  const showRunner = !recording && !transcribing && !disabled && value.length === 0;
  const runnerRadius = u(22) - 1;

  // While recording, send = transcribe and send in one tap (or just fill the box when sending is blocked).
  const sendSpoken = () =>
    void dictation.finish((text) => {
      const full = value.trim() ? `${value.trimEnd()} ${text}` : text;
      if (disabled) {
        setValue(full);
        inputRef.current?.focus();
        return;
      }
      onSend(full);
      setValue('');
    });

  const primaryEnabled = recording || stopping || canSend;
  const primary = recording
    ? { onPress: sendSpoken, label: 'Send voice message', icon: <ArrowUp size={u(17)} strokeWidth={2.6} color={p.onAccent} /> }
    : stopping
      ? { onPress: onStop, label: 'Stop generating', icon: <Square size={u(13)} strokeWidth={2.4} fill={p.onAccent} color={p.onAccent} /> }
      : { onPress: submit, label: 'Send message', icon: <ArrowUp size={u(17)} strokeWidth={2.6} color={p.onAccent} /> };

  return (
    <View style={s.composer}>
      <View style={s.inputPill}>
        {showRunner ? (
          <>
            <LiveRunnerBorder active={focused} borderRadius={runnerRadius} />
            <LiveRunnerSurface color={p.field(1)} borderRadius={runnerRadius} />
          </>
        ) : null}
        {recording ? (
          <>
            <Pressable
              onPress={dictation.cancel}
              accessibilityRole="button"
              accessibilityLabel="Cancel recording"
              hitSlop={6}
              style={({ pressed }) => [s.mic, s.recCancel, pressed && s.pressed]}
            >
              <X size={u(16)} color={p.ink} />
            </Pressable>
            <View style={s.recBody} accessibilityLiveRegion="polite">
              <RecordingDot color={p.orangeDeep} size={u(8)} />
              <Text style={s.recLabel}>Listening…</Text>
              <Text style={s.recClock}>{formatRecordingClock(dictation.durationMillis)}</Text>
            </View>
            <Pressable
              onPress={() => void dictation.finish()}
              accessibilityRole="button"
              accessibilityLabel="Done, put text in the box"
              hitSlop={6}
              style={({ pressed }) => [s.mic, s.recDone, pressed && s.pressed]}
            >
              <Check size={u(17)} strokeWidth={2.6} color={p.amberText} />
            </Pressable>
          </>
        ) : transcribing ? (
          <View style={s.recBody} accessibilityLiveRegion="polite">
            <ActivityIndicator size="small" color={p.amber} />
            <Text style={s.recLabel}>Turning speech into text…</Text>
          </View>
        ) : (
          <>
            <Sparkles size={u(16)} color={p.amber} />
            <TextInput
              ref={inputRef}
              value={value}
              onChangeText={setValue}
              placeholder="Ask your coach anything"
              placeholderTextColor={p.muted}
              style={s.input}
              returnKeyType="send"
              onSubmitEditing={submit}
              multiline={false}
            />
            <Pressable
              onPress={dictation.start}
              accessibilityRole="button"
              accessibilityLabel="Speak instead of typing"
              hitSlop={6}
              style={({ pressed }) => [s.mic, pressed && s.pressed]}
            >
              <Mic size={u(17)} color={p.ink} />
            </Pressable>
          </>
        )}
      </View>

      <Pressable
        onPress={primary.onPress}
        disabled={!primaryEnabled}
        accessibilityRole="button"
        accessibilityLabel={primary.label}
        accessibilityState={{ disabled: !primaryEnabled }}
        hitSlop={4}
        style={({ pressed }) => [
          s.send,
          { opacity: primaryEnabled ? 1 : 0.45 },
          pressed && s.pressed,
        ]}
      >
        <PillGradient from={p.amberLight} to={p.orangeDeep} />
        {primary.icon}
      </Pressable>
    </View>
  );
}
