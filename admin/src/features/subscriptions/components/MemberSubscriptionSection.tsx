'use client';

import React, { useId, useState } from 'react';
import { Ban, CalendarPlus, CircleArrowUp, Gift } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { subscriptionsApi } from '../api';
import { useAdminMutation } from '../hooks/useAdminMutation';
import type { MemberSubscription, SubscriptionPlan } from '../types';
import {
  buildValidity,
  EMPTY_VALIDITY,
  formatDate,
  hasLiveSubscription,
  humanize,
  manageableSubscription,
  statusTone,
  type ValidityDraft,
} from '../utils/format';
import { Field, FormError, NoteField, ValidityFields } from './FormFields';
import { GatedActions, type GatedAction } from './GatedActions';

type Mode = 'grant' | 'extend' | 'change' | 'revoke';

const DIALOG: Record<Mode, { title: string; description: string; confirm: string; busy: string }> = {
  grant: {
    title: 'Grant complimentary access',
    description: 'Starts a ₹0 complimentary subscription now. A ₹0 billing record is written.',
    confirm: 'Grant access',
    busy: 'Granting…',
  },
  extend: {
    title: 'Extend validity',
    description: 'Adds time to the current expiry date.',
    confirm: 'Extend',
    busy: 'Extending…',
  },
  change: {
    title: 'Change plan',
    description: 'Replaces the current complimentary subscription with one on the new plan.',
    confirm: 'Change plan',
    busy: 'Changing…',
  },
  revoke: {
    title: 'Revoke subscription',
    description: 'Ends access now. The member returns to the default plan.',
    confirm: 'Revoke',
    busy: 'Revoking…',
  },
};

interface Props {
  view: MemberSubscription;
  plans: readonly SubscriptionPlan[];
  plansError: string | null;
  onChanged: () => void;
}

/** The member's current plan and the complimentary-access actions the admin API supports. */
export function MemberSubscriptionSection({ view, plans, plansError, onChanged }: Props) {
  const { entitlement, member } = view;
  const live = hasLiveSubscription(view);
  const manageable = manageableSubscription(view);
  const subscription = entitlement.subscription;
  const { run, isBusy } = useAdminMutation();
  const planFieldId = useId();

  const [mode, setMode] = useState<Mode | null>(null);
  const [planCode, setPlanCode] = useState('');
  const [validity, setValidity] = useState<ValidityDraft>(EMPTY_VALIDITY);
  const [keepExpiry, setKeepExpiry] = useState(true);
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const grantablePlans = plans.filter((plan) => plan.isActive && !plan.isDefault);
  const changeTargets = grantablePlans.filter((plan) => plan.code !== subscription?.planCode);
  const planName = (code: string) => plans.find((plan) => plan.code === code)?.name ?? code;

  const open = (next: Mode) => {
    setMode(next);
    const targets = next === 'change' ? changeTargets : grantablePlans;
    setPlanCode(targets[0]?.code ?? '');
    setValidity(EMPTY_VALIDITY);
    setKeepExpiry(true);
    setNote('');
    setFormError(null);
  };

  const close = () => {
    if (!isBusy) setMode(null);
  };

  const submit = async () => {
    if (!mode) return;
    setFormError(null);
    const needsValidity = mode === 'grant' || mode === 'extend' || (mode === 'change' && !keepExpiry);
    const builtValidity = needsValidity ? buildValidity(validity) : null;
    if (typeof builtValidity === 'string') return setFormError(builtValidity);
    if ((mode === 'grant' || mode === 'change') && !planCode) return setFormError('Choose a plan.');
    if (mode === 'revoke' && !note.trim()) return setFormError('A reason is required to revoke.');

    const reason = note.trim() || undefined;
    const ok = await (async () => {
      switch (mode) {
        case 'grant':
          return run(
            () => subscriptionsApi.grant(member.id, { planCode, validity: builtValidity!, note: reason }),
            `${planName(planCode)} access granted.`,
            'Could not grant access.',
          );
        case 'extend':
          return run(
            () => subscriptionsApi.extend(member.id, { validity: builtValidity!, reason }),
            'Subscription extended.',
            'Could not extend the subscription.',
          );
        case 'change':
          return run(
            () =>
              subscriptionsApi.changePlan(member.id, {
                planCode,
                ...(builtValidity ? { validity: builtValidity } : {}),
                reason,
              }),
            `Plan changed to ${planName(planCode)}.`,
            'Could not change the plan.',
          );
        case 'revoke':
          return run(
            () => subscriptionsApi.revoke(member.id, note),
            'Subscription revoked.',
            'Could not revoke the subscription.',
          );
      }
    })();
    if (ok) {
      setMode(null);
      onChanged();
    }
  };

  const noPlans = plansError ? 'Plans could not be loaded.' : grantablePlans.length === 0 ? 'No paid plan is active.' : undefined;
  const notManageable = !live
    ? 'The member has no live subscription.'
    : !manageable
      ? 'Store subscriptions are managed by their provider.'
      : undefined;

  const actions: GatedAction[] = [
    {
      label: 'Grant complimentary access',
      icon: Gift,
      capability: 'grantComplimentary',
      tone: 'primary',
      onAction: () => open('grant'),
      blockedReason: live ? 'Grant is available when the member has no live subscription.' : noPlans,
    },
    { label: 'Extend validity', icon: CalendarPlus, capability: 'extendSubscription', onAction: () => open('extend'), blockedReason: notManageable },
    {
      label: 'Change plan',
      icon: CircleArrowUp,
      capability: 'changePlan',
      onAction: () => open('change'),
      blockedReason: notManageable ?? (changeTargets.length === 0 ? 'No other active plan.' : undefined),
    },
    { label: 'Revoke', icon: Ban, capability: 'revokeSubscription', tone: 'danger', onAction: () => open('revoke'), blockedReason: notManageable },
  ];

  const dialog = mode ? DIALOG[mode] : null;
  const planOptions = mode === 'change' ? changeTargets : grantablePlans;

  return (
    <section aria-labelledby="member-subscription-heading" className="space-y-3">
      <h3 id="member-subscription-heading" className="eyebrow">
        Subscription
      </h3>

      <dl className="grid grid-cols-2 gap-4 rounded-lg border border-ink-800 bg-ink-900/40 p-4 sm:grid-cols-4">
        <div>
          <dt className="text-xs text-ink-400">Plan</dt>
          <dd className="mt-1 text-[13px] font-medium text-ink-100">{entitlement.plan.name}</dd>
        </div>
        <div>
          <dt className="text-xs text-ink-400">Status</dt>
          <dd className="mt-1">
            {subscription ? (
              <Badge variant={statusTone(subscription.status)}>{humanize(subscription.status)}</Badge>
            ) : (
              <Badge variant="neutral">Default plan</Badge>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-ink-400">Access until</dt>
          <dd className="mt-1 text-[13px] font-medium text-ink-100">
            {entitlement.accessExpiresAt ? formatDate(entitlement.accessExpiresAt) : 'No expiry'}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-ink-400">Source</dt>
          <dd className="mt-1 text-[13px] font-medium text-ink-100">
            {subscription ? `${humanize(subscription.grantType)} · ${humanize(subscription.provider)}` : 'Default'}
          </dd>
        </div>
        {subscription?.grantNote ? (
          <div className="col-span-2 sm:col-span-4">
            <dt className="text-xs text-ink-400">Grant note</dt>
            <dd className="mt-1 text-[13px] text-ink-200">{subscription.grantNote}</dd>
          </div>
        ) : null}
      </dl>

      <GatedActions actions={actions} />

      {dialog ? (
        <ConfirmDialog
          isOpen
          onClose={close}
          onConfirm={() => void submit()}
          title={dialog.title}
          description={dialog.description}
          confirmLabel={dialog.confirm}
          busyLabel={dialog.busy}
          isBusy={isBusy}
          tone={mode === 'revoke' ? 'danger' : 'primary'}
        >
          <div className="space-y-4">
            {mode === 'grant' || mode === 'change' ? (
              <Field label="Plan" htmlFor={planFieldId}>
                <select id={planFieldId} className="input" value={planCode} onChange={(event) => setPlanCode(event.target.value)}>
                  {planOptions.map((plan) => (
                    <option key={plan.code} value={plan.code}>
                      {plan.name}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}

            {mode === 'change' ? (
              <label className="flex items-center gap-2 text-[13px] text-ink-200">
                <input type="checkbox" checked={keepExpiry} onChange={(event) => setKeepExpiry(event.target.checked)} />
                Keep the current expiry date
                {subscription ? ` (${formatDate(subscription.expiresAt)})` : ''}
              </label>
            ) : null}

            {mode === 'grant' || mode === 'extend' || (mode === 'change' && !keepExpiry) ? (
              <ValidityFields
                value={validity}
                onChange={setValidity}
                label={mode === 'extend' ? 'Add' : 'Validity'}
                hint={mode === 'extend' && subscription ? `Current expiry: ${formatDate(subscription.expiresAt)}.` : undefined}
              />
            ) : null}

            <NoteField
              label={mode === 'grant' ? 'Note' : 'Reason'}
              value={note}
              onChange={setNote}
              required={mode === 'revoke'}
            />
            <FormError message={formError} />
          </div>
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
