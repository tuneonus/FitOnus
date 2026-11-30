import { useEffect } from 'react';
import { coachGate, isDailyLimitActive, useAllowanceGateStore } from '../stores/allowance-gate-store';
import { useNow } from './use-now';
import { useAiUsage } from './use-subscription';

/**
 * Coach's view of the AI allowance: blocked while a window cannot cover one coach request, until it resets or a
 * refreshed allowance (an upgrade or grant) lifts it. A refusal re-reads usage (see AllowanceUpgradeHost).
 * `dailyBlocked` is the separate daily fair-use limit, which only its reset lifts.
 */
export function useCoachAllowanceGate() {
  const block = useAllowanceGateStore((st) => st.block);
  const clear = useAllowanceGateStore((st) => st.clear);
  const dailyBlock = useAllowanceGateStore((st) => st.dailyBlock);
  const clearDaily = useAllowanceGateStore((st) => st.clearDaily);
  const openSheet = useAllowanceGateStore((st) => st.openSheet);
  const usage = useAiUsage();
  const now = useNow(30_000);
  const data = usage.data?.available ? usage.data.data : null;
  const gate = coachGate({ block, usage: data, usageFetchedAt: usage.dataUpdatedAt, now });
  const dailyBlocked = isDailyLimitActive(dailyBlock, now);

  useEffect(() => {
    if (gate.stale) clear();
  }, [gate.stale, clear]);

  useEffect(() => {
    if (dailyBlock && !dailyBlocked) clearDaily();
  }, [dailyBlock, dailyBlocked, clearDaily]);

  // A window that has reset needs fresh numbers.
  const { refetch } = usage;
  const anyReset = (data?.windows ?? []).some((w) => Date.parse(w.resetsAt) <= now);
  useEffect(() => {
    if (anyReset) void refetch();
  }, [anyReset, refetch]);

  return {
    ...gate,
    now,
    openSheet,
    windows: data?.windows ?? [],
    dailyBlocked,
    dailyResetsAt: dailyBlocked ? dailyBlock!.resetsAt : null,
  };
}
