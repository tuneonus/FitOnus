import React, { useState } from 'react';
import { View, TextInput, Pressable } from 'react-native';
import { ArrowUp, Mic, Sparkles, Square } from 'lucide-react-native';
import { PillGradient } from '@/shared/components/glass';
import { useCoachStyles } from '../screens/coach.styles';

type ComposerProps = {
  onSend: (text: string) => void;
  onVoice: () => void;
  disabled?: boolean;
  streaming?: boolean;
  onStop?: () => void;
};

export function Composer({ onSend, onVoice, disabled, streaming, onStop }: ComposerProps) {
  const { s, u, g: p } = useCoachStyles();
  const [value, setValue] = useState('');

  const submit = () => {
    if (!value.trim() || disabled) return;
    onSend(value);
    setValue('');
  };
  const canSend = value.trim().length > 0 && !disabled;
  const stopping = Boolean(streaming && onStop);

  return (
    <View style={s.composer}>
      <View style={s.inputPill}>
        <Sparkles size={u(16)} color={p.amber} />
        <TextInput
          value={value}
          onChangeText={setValue}
          placeholder="Ask about sleep, meals, training or progress..."
          placeholderTextColor={p.muted}
          style={s.input}
          returnKeyType="send"
          onSubmitEditing={submit}
          multiline={false}
        />
        <Pressable
          onPress={onVoice}
          accessibilityRole="button"
          accessibilityLabel="Voice coach"
          hitSlop={6}
          style={({ pressed }) => [s.mic, pressed && s.pressed]}
        >
          <Mic size={u(17)} color={p.ink} />
        </Pressable>
      </View>

      <Pressable
        onPress={stopping ? onStop : submit}
        disabled={!stopping && !canSend}
        accessibilityRole="button"
        accessibilityLabel={stopping ? 'Stop generating' : 'Send message'}
        accessibilityState={{ disabled: !stopping && !canSend }}
        style={({ pressed }) => [
          s.send,
          { opacity: stopping || canSend ? 1 : 0.45 },
          pressed && s.pressed,
        ]}
      >
        <PillGradient from={p.amberLight} to={p.orangeDeep} />
        {stopping ? (
          <Square size={u(15)} strokeWidth={2.4} fill={p.onAccent} color={p.onAccent} />
        ) : (
          <ArrowUp size={u(20)} strokeWidth={2.6} color={p.onAccent} />
        )}
      </Pressable>
    </View>
  );
}
