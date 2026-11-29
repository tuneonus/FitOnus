'use client';

import React, { useId } from 'react';
import { Lock, type LucideIcon } from 'lucide-react';
import { MONETIZATION_CAPABILITIES, type MonetizationCapability } from '../capabilities';

export interface GatedAction {
  label: string;
  icon: LucideIcon;
  capability: MonetizationCapability;
  tone?: 'primary' | 'secondary' | 'danger';
  /** Runs the action. Only used once its capability is available. */
  onAction?: () => void;
  /** Why the action does not apply to the current record (for example, no live subscription). Disables it. */
  blockedReason?: string;
}

const TONE_CLASS: Record<NonNullable<GatedAction['tone']>, string> = {
  primary: 'btn-primary',
  secondary: 'btn-secondary',
  danger: 'btn-danger-ghost',
};

/**
 * Admin actions gated on backend availability. An unavailable action renders disabled. Disabled buttons receive no
 * pointer events in this design system (so a tooltip would never show), so the reason is printed below the group
 * and linked to each disabled button with aria-describedby.
 */
export function GatedActions({ actions }: { actions: readonly GatedAction[] }) {
  const reasonId = useId();
  const reasons = Array.from(
    new Set(
      actions
        .map((action) => {
          const status = MONETIZATION_CAPABILITIES[action.capability];
          return status.available ? action.blockedReason : status.reason;
        })
        .filter((reason): reason is string => Boolean(reason)),
    ),
  );

  return (
    <div>
      <div className="flex flex-wrap gap-2">
        {actions.map(({ label, icon: Icon, capability, tone = 'secondary', onAction, blockedReason }) => {
          const enabled = MONETIZATION_CAPABILITIES[capability].available && onAction !== undefined && !blockedReason;
          return (
            <button
              key={label}
              type="button"
              className={`btn btn-sm ${TONE_CLASS[tone]}`}
              disabled={!enabled}
              onClick={enabled ? onAction : undefined}
              aria-describedby={enabled ? undefined : reasonId}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          );
        })}
      </div>
      {reasons.length > 0 && (
        <div id={reasonId} className="mt-2 space-y-1">
          {reasons.map((reason) => (
            <p key={reason} className="field-hint flex items-center gap-1.5">
              <Lock className="h-3 w-3 shrink-0" />
              {reason}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
