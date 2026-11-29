import { useEffect } from 'react';
import { coachGate, useAllowanceGateStore } from '../stores/allowance-gate-store';
import { useNow } from './use-now';
import { useAiUsage } from './use-subscription';

/**
 * Coach's view of the AI allowance: blocked while a window cannot cover one coach request, until it resets or a
 * refreshed allowance (an upgrade or grant) lifts it. A refusal re-reads usage (see AllowanceUpgradeHost).
 */
export function useCoachAllowanceGate() {
  const block = useAllowanceGateStore((st) => st.block);
  const clear = useAllowanceGateStore((st) => st.clear);
  const openSheet = useAllowanceGateStore((st) => st.openSheet);
  const usage = useAiUsage();
  const now = useNow(30_000);
  const data = usage.data?.available ? usage.data.data : null;
  const gate = coachGate({ block, usage: data, usageFetchedAt: usage.dataUpdatedAt, now });

  useEffect(() => {
    if (gate.stale) clear();
  }, [gate.stale, clear]);

  // A window that has reset needs fresh numbers.
  const { refetch } = usage;
  const anyReset = (data?.windows ?? []).some((w) => Date.parse(w.resetsAt) <= now);
  useEffect(() => {
    if (anyReset) void refetch();
  }, [anyReset, refetch]);

  return { ...gate, now, openSheet };
}
