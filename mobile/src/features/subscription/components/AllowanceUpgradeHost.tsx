import React, { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLimitAction } from '../hooks/use-limit-action';
import { useNow } from '../hooks/use-now';
import { blockWindow, useAllowanceGateStore } from '../stores/allowance-gate-store';
import { UpgradeSheet } from './UpgradeSheet';

/**
 * App-wide: opens the upgrade sheet when any AI request is refused with AI_ALLOWANCE_EXCEEDED, and re-reads the
 * member's subscription and allowance so every screen reflects the refusal.
 */
export function AllowanceUpgradeHost() {
  const block = useAllowanceGateStore((st) => st.block);
  const sheetOpen = useAllowanceGateStore((st) => st.sheetOpen);
  const closeSheet = useAllowanceGateStore((st) => st.closeSheet);
  const queryClient = useQueryClient();
  const now = useNow();
  const { actionFor } = useLimitAction();
  // Only an upgrade that lifts the refused limit is offered; ended or top-plan members see the limit notices instead.
  const offer = actionFor(block?.period ?? null, block?.unitLimit ?? null) === 'upgrade';

  const at = block?.at;
  useEffect(() => {
    if (at != null) void queryClient.invalidateQueries({ queryKey: ['subscription'] });
  }, [at, queryClient]);

  return (
    <UpgradeSheet
      open={sheetOpen && offer}
      onClose={closeSheet}
      window={blockWindow(block)}
      currentPlan={block?.planCode ?? null}
      now={now}
    />
  );
}
