import React, { useCallback, useEffect, useRef } from 'react';
import { View, ScrollView, StatusBar } from 'react-native';
import { KeyboardAvoidingView, useKeyboardState } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation, useRouteParams } from '@/app/navigation/NavigationContext';
import { StatusBanner } from '@/shared/components/ui/StatusBanner';
import { useHealthStore } from '@/features/health-integration/store/healthStore';
import { useCoachAllowanceGate } from '@/features/subscription/hooks/use-coach-allowance-gate';
import { CoachLimitNotice } from '@/features/subscription/components/CoachLimitNotice';
import { useCoachStore } from '../store/coachStore';
import { CoachHero } from '../components/CoachHero';
import { CoachWelcome } from '../components/CoachWelcome';
import { AssistantMessage } from '../components/AssistantMessage';
import { UserMessage } from '../components/UserMessage';
import { Composer } from '../components/Composer';
import { useCoachStyles } from './coach.styles';

export function CoachScreen() {
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardState((st) => st.isVisible);
  const { s, g } = useCoachStyles();
  const { navigate, goBack, isTabRoot } = useNavigation();
  const params = useRouteParams<{ q?: string }>();
  const { messages, busy, streaming, send, stopGeneration, retry, setActionStatus, newConversation, stopSpeech } =
    useCoachStore();
  const offline = useHealthStore((st) => st.status === 'offline');
  const allowance = useCoachAllowanceGate();
  const { blocked: allowanceBlocked, dailyBlocked, openSheet: openUpgrade } = allowance;
  // At the AI allowance limit every entry point offers the upgrade instead of sending; at the daily limit (the same
  // on every plan) nothing sends until it resets. The notice above the composer says which and when.
  const ask = useCallback(
    (text: string) => {
      if (allowanceBlocked) openUpgrade();
      else if (!dailyBlocked) send(text);
    },
    [allowanceBlocked, dailyBlocked, openUpgrade, send],
  );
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
        {/* Android draws edge-to-edge, so the window no longer resizes for the keyboard. Keyboard Controller's view
            adds the keyboard height as padding on both platforms, which lifts the composer above the keyboard. */}
        <KeyboardAvoidingView behavior="padding" style={s.flex}>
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

          {/* Sits above the floating tab bar, matching Screen's footer padding. AppShell hides the tab bar while the
              keyboard is open, so the composer then needs only a small gap above the keyboard. */}
          <View style={[s.footer, { paddingBottom: keyboardVisible ? 12 : Math.max(insets.bottom, 12) + 84 }]}>
            <View style={s.composerNotice}>
              <CoachLimitNotice gate={allowance} onUpgrade={openUpgrade} onRenew={() => navigate('subscriptionExpired')} />
            </View>
            <Composer
              onSend={ask}
              disabled={busy || allowanceBlocked || dailyBlocked}
              streaming={streaming}
              onStop={stopGeneration}
            />
          </View>
        </KeyboardAvoidingView>
      </View>
  );
}
