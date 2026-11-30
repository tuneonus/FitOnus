import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { AlertCircle, Gauge, X } from 'lucide-react-native';
import { useLimitAction } from '../hooks/use-limit-action';
import { usageColor, useSubscriptionStyles } from '../screens/subscription.styles';
import type { AllowancePeriod, AllowanceWindow } from '../types/subscription';
import { coachLimitNotice } from '../utils/limit-notice';

/**
 * A single line above the Coach composer when the member is near or at a limit (see coachLimitNotice), with a
 * Renew or Upgrade link where that would lift the limit (see limitAction). Nothing shows below 80% of an allowance.
 */
export function CoachLimitNotice({
  gate,
  onUpgrade,
  onRenew,
}: {
  gate: {
    blocked: boolean;
    period: AllowancePeriod | null;
    resetsAt: string | null;
    dailyResetsAt: string | null;
    windows: AllowanceWindow[];
    now: number;
  };
  onUpgrade: () => void;
  onRenew: () => void;
}) {
  const { s, u, g } = useSubscriptionStyles();
  const { actionFor } = useLimitAction();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const notice = coachLimitNotice({ ...gate, actionFor });
  if (!notice || (notice.dismissKey && notice.dismissKey === dismissed)) return null;

  const error = notice.tone === 'error';
  const color = error ? usageColor(g, 100) : g.amberText;
  const Icon = error ? AlertCircle : Gauge;
  return (
    <View
      accessibilityRole={error ? 'alert' : undefined}
      accessibilityLiveRegion="polite"
      style={[
        s.notice,
        {
          backgroundColor: error ? 'rgba(255, 122, 138, 0.12)' : g.warnSoft,
          borderColor: error ? 'rgba(255, 122, 138, 0.28)' : g.line,
        },
      ]}
    >
      <Icon size={u(14)} color={color} strokeWidth={2.2} />
      <Text style={[s.noticeText, { color: error ? color : g.inkSoft }]} numberOfLines={2}>
        {notice.text}
      </Text>
      {notice.action ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={notice.action === 'renew' ? 'Renew plan' : 'Upgrade plan'}
          hitSlop={8}
          onPress={notice.action === 'renew' ? onRenew : onUpgrade}
        >
          <Text style={s.noticeAction}>{notice.action === 'renew' ? 'Renew' : 'Upgrade'}</Text>
        </Pressable>
      ) : null}
      {notice.dismissKey ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss usage warning"
          hitSlop={8}
          onPress={() => setDismissed(notice.dismissKey)}
          style={s.noticeClose}
        >
          <X size={u(14)} color={g.muted} strokeWidth={2.2} />
        </Pressable>
      ) : null}
    </View>
  );
}
