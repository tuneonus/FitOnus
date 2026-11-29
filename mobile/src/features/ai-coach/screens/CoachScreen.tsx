import React, { useCallback, useEffect, useRef } from 'react';
import { View, ScrollView, StatusBar, KeyboardAvoidingView, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation, useRouteParams } from '@/app/navigation/NavigationContext';
import { StatusBanner } from '@/shared/components/ui/StatusBanner';
import { useHealthStore } from '@/features/health-integration/store/healthStore';
import { useCoachAllowanceGate } from '@/features/subscription/hooks/use-coach-allowance-gate';
import { formatCountdown, formatResetDate } from '@/features/subscription/utils/subscription-format';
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
  const allowance = useCoachAllowanceGate();
  const { blocked: allowanceBlocked, openSheet: openUpgrade } = allowance;
  // At the AI allowance limit every entry point offers the upgrade instead of sending.
  const ask = useCallback(
    (text: string) => (allowanceBlocked ? openUpgrade() : send(text)),
    [allowanceBlocked, openUpgrade, send],
  );
  const resetIn = allowance.resetsAt ? formatCountdown(allowance.resetsAt, allowance.now) : null;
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
      ask(params.q);
    }
  }, [params.q, ask]);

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
              {allowanceBlocked ? (
                <StatusBanner
                  tone="error"
                  title={allowance.period ? `Your ${allowance.period} AI allowance is used up` : 'Your AI allowance is used up'}
                  body={
                    allowance.resetsAt
                      ? `Coach is paused until ${formatResetDate(allowance.resetsAt)}.${resetIn ? ` Resets in ${resetIn}.` : ''}`
                      : 'Coach is paused until your allowance resets.'
                  }
                  actionLabel="Upgrade"
                  onAction={openUpgrade}
                />
              ) : null}
              {welcome ? (
                <CoachWelcome onAsk={ask} />
              ) : (
                <View style={s.messages}>
                  {messages.map((m) =>
                    m.role === 'user' ? (
                      <UserMessage key={m.id} text={m.text ?? ''} />
                    ) : (
                      <AssistantMessage
                        key={m.id}
                        message={m}
                        onFollowUp={ask}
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
              onSend={ask}
              onVoice={() => navigate('voiceCoach')}
              disabled={busy || allowanceBlocked}
              streaming={streaming}
              onStop={stopGeneration}
            />
          </View>
        </KeyboardAvoidingView>
      </View>
  );
}
