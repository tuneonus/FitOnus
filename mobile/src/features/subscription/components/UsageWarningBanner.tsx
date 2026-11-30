import React from 'react';
import { StatusBanner } from '@/shared/components/ui/StatusBanner';
import type { AllowanceWindow } from '../types/subscription';
import { warningCopy } from '../utils/subscription-format';

/**
 * Approved usage warnings: nothing below 80%; an amber warning at 80%; a persistent (not dismissible) warning at
 * 90%; at 100% an error that links to the dedicated AI Limit Reached screen. Reuses the shared StatusBanner.
 */
export function UsageWarningBanner({
  window,
  now,
  onUpgrade,
  upgradeLabel = 'Upgrade',
  onLimitDetails,
}: {
  window: AllowanceWindow;
  now: number;
  onUpgrade?: (() => void) | undefined;
  /** 'Renew' after the subscription has ended. */
  upgradeLabel?: string | undefined;
  onLimitDetails?: (() => void) | undefined;
}) {
  const copy = warningCopy(window, now);
  if (!copy) return null;
  const action =
    copy.level === 100
      ? onLimitDetails && { actionLabel: 'Details', onAction: onLimitDetails }
      : onUpgrade && { actionLabel: upgradeLabel, onAction: onUpgrade };
  return (
    <StatusBanner tone={copy.level === 100 ? 'error' : 'warning'} title={copy.title} body={copy.body} {...(action || {})} />
  );
}
