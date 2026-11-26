import React, { useEffect, useRef } from 'react';
import { View, ScrollView, StatusBar, KeyboardAvoidingView, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation, useRouteParams } from '@/app/navigation/NavigationContext';
import { StatusBanner } from '@/shared/components/ui/StatusBanner';
import { useHealthStore } from '@/features/health-integration/store/healthStore';
import { useCoachStore } from '../store/coachStore';
import { CoachHero } from '../components/CoachHero';
import { CoachWelcome } from '../components/CoachWelcome';
import { AssistantMessage } from '../components/AssistantMessage';
import { UserMessage } from '../components/UserMessage';
import { Composer } from '../components/Composer';
import { useCoachStyles } from './coach.styles';

export function CoachScreen() {
  const insets = useSafeAreaInsets();
  const { s, g } = useCoachStyles();
  const { navigate, goBack, isTabRoot } = useNavigation();
  const params = useRouteParams<{ q?: string }>();
  const { messages, busy, streaming, send, stopGeneration, retry, setActionStatus, newConversation, stopSpeech } =
    useCoachStore();
  const offline = useHealthStore((st) => st.status === 'offline');
  const sentParam = useRef(false);
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const welcome = messages.length === 0;

  useEffect(() => {
    return () => {
      void stopSpeech();
    };
  }, [stopSpeech]);

  useEffect(() => {
    if (params.q && !sentParam.current) {
      sentParam.current = true;
      send(params.q);
    }
  }, [params.q, send]);

  return (
      <View style={s.root}>
        <StatusBar barStyle={g.statusBar} />
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={s.flex}>
          <ScrollView
            ref={scrollRef}
            style={s.flex}
            contentContainerStyle={[s.content, { paddingBottom: 24 }]}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            onContentSizeChange={() => {
              if (!welcome) scrollRef.current?.scrollToEnd({ animated: true });
            }}
          >
            <CoachHero
              welcome={welcome}
              onBack={isTabRoot ? undefined : goBack}
              onHistory={isTabRoot ? () => navigate('coachHistory') : undefined}
              onMemory={() => navigate('aiMemory')}
              onNewChat={newConversation}
              canStartNew={!welcome}
            />
            <View style={s.sections}>
              {offline ? (
                <StatusBanner
                  tone="offline"
                  title="You’re offline"
                  body="The coach needs a connection to answer. Your messages will fail until you reconnect."
                />
              ) : null}
              {welcome ? (
                <CoachWelcome onAsk={send} />
              ) : (
                <View style={s.messages}>
                  {messages.map((m) =>
                    m.role === 'user' ? (
                      <UserMessage key={m.id} text={m.text ?? ''} />
                    ) : (
                      <AssistantMessage
                        key={m.id}
                        message={m}
                        onFollowUp={send}
                        onRetry={() => retry(m.id)}
                        onActionStatus={(actionId, status, text) =>
                          setActionStatus(m.id, actionId, status, text)
                        }
                      />
                    ),
                  )}
                </View>
              )}
            </View>
          </ScrollView>

          {/* Sits above the floating tab bar, matching Screen's footer padding. */}
          <View style={[s.footer, { paddingBottom: Math.max(insets.bottom, 12) + 84 }]}>
            <Composer
              onSend={send}
              onVoice={() => navigate('voiceCoach')}
              disabled={busy}
              streaming={streaming}
              onStop={stopGeneration}
            />
          </View>
        </KeyboardAvoidingView>
      </View>
  );
}
