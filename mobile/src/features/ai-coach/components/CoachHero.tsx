import React from 'react';
import { Text, View } from 'react-native';
import { Brain, History, Sparkles, SquarePen } from 'lucide-react-native';
import { useAuthStore } from '@/features/auth/stores/auth-store';
import { useProfile } from '@/features/profile/hooks/use-profile';
import { GlassHeader, RoundIconButton } from '@/shared/components/glass';
import { useCoachStyles } from '../screens/coach.styles';

type Props = {
  /** The full welcome header (robot, title and greeting); a conversation shows only the top row. */
  welcome: boolean;
  onBack?: (() => void) | undefined;
  onHistory?: (() => void) | undefined;
  onMemory: () => void;
  onNewChat: () => void;
  canStartNew: boolean;
};

export function CoachHero({ welcome, onBack, onHistory, onMemory, onNewChat, canStartNew }: Props) {
  const { s, u, g } = useCoachStyles();
  const user = useAuthStore((st) => st.user);
  const { data: profile } = useProfile();
  const firstName = (profile?.name || user?.name || '').trim().split(/\s+/)[0] || 'there';

  const actions = (
    <>
      {onHistory ? <RoundIconButton icon={History} label="Conversation history" onPress={onHistory} /> : null}
      <RoundIconButton icon={Brain} label="AI memory" onPress={onMemory} />
      <RoundIconButton icon={SquarePen} label="New conversation" onPress={onNewChat} disabled={!canStartNew} />
    </>
  );

  if (!welcome) {
    return <GlassHeader onBack={onBack} actions={actions} style={{ paddingBottom: u(6) }} />;
  }

  return (
    <GlassHeader
      onBack={onBack}
      actions={actions}
      title="AI Coach"
      titleAccessory={
        <View style={s.sparkle}>
          <Sparkles size={u(14)} color={g.amber} fill={g.amber} />
        </View>
      }
      subtitle="Your personal fitness, nutrition and wellness coach"
      subtitleStyle={s.subtitle}
      photo={{
        source: require('../../../../assets/images/coach-robot.jpg'),
        width: '46%',
        top: u(40),
        aspectRatio: 372 / 270,
      }}
      style={{ paddingBottom: u(14) }}
    >
      <Text style={s.greeting}>Hi {firstName}! 👋</Text>
      <Text style={s.question}>What’s on your mind today?</Text>
    </GlassHeader>
  );
}
