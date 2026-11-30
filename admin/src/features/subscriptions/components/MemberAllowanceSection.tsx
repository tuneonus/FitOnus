'use client';

import React, { useCallback, useId, useState } from 'react';
import { Gift, RefreshCw, SlidersHorizontal, Undo2 } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ErrorState } from '@/components/ui/ErrorState';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { subscriptionsApi } from '../api';
import { useAdminMutation } from '../hooks/useAdminMutation';
import { useAdminResource } from '../hooks/useAdminResource';
import { ALLOWANCE_PERIODS, MAX_UNIT_LIMIT, type AllowanceAdjustment, type AllowancePeriod } from '../types';
import {
  endOfUtcDay,
  featureLabel,
  formatDate,
  formatDateTime,
  formatNumber,
  formatUsd,
  parseWholeNumber,
  startOfUtcDay,
} from '../utils/format';
import { Field, FormError, NoteField } from './FormFields';
import { GatedActions } from './GatedActions';

type AdjustmentType = AllowanceAdjustment['type'];

const adjustmentState = (adjustment: AllowanceAdjustment, now: number) => {
  if (adjustment.revokedAt) return { label: 'Revoked', variant: 'disabled' as const, live: false };
  if (adjustment.endsAt && new Date(adjustment.endsAt).getTime() <= now)
    return { label: 'Ended', variant: 'neutral' as const, live: false };
  if (new Date(adjustment.startsAt).getTime() > now) return { label: 'Scheduled', variant: 'info' as const, live: true };
  return { label: 'In force', variant: 'active' as const, live: true };
};

/** The member's allowance windows, AI usage for a date range, and bonus/override adjustments. */
export function MemberAllowanceSection({ userId }: { userId: string }) {
  const [range, setRange] = useState({ from: '', to: '' });
  const [appliedRange, setAppliedRange] = useState({ from: '', to: '' });
  const usage = useAdminResource(
    `${userId}:${appliedRange.from}:${appliedRange.to}`,
    useCallback(() => subscriptionsApi.getMemberUsage(userId, appliedRange), [userId, appliedRange]),
  );
  const adjustments = useAdminResource(
    userId,
    useCallback(() => subscriptionsApi.listAdjustments(userId), [userId]),
  );
  const { run, isBusy } = useAdminMutation();
  const ids = useId();

  const [createType, setCreateType] = useState<AdjustmentType | null>(null);
  const [period, setPeriod] = useState<AllowancePeriod>('daily');
  const [units, setUnits] = useState('');
  const [startsOn, setStartsOn] = useState('');
  const [endsOn, setEndsOn] = useState('');
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<AllowanceAdjustment | null>(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [now] = useState(() => Date.now());

  const refresh = () => {
    void usage.reload();
    void adjustments.reload();
  };

  const openCreate = (type: AdjustmentType) => {
    setCreateType(type);
    setPeriod('daily');
    setUnits('');
    setStartsOn('');
    setEndsOn('');
    setReason('');
    setFormError(null);
  };

  const submitCreate = async () => {
    if (!createType) return;
    setFormError(null);
    const parsedUnits = parseWholeNumber(units, createType === 'bonus' ? 1 : 0, MAX_UNIT_LIMIT);
    if (parsedUnits === null) {
      return setFormError(
        createType === 'bonus'
          ? `Bonus units must be a whole number from 1 to ${formatNumber(MAX_UNIT_LIMIT)}.`
          : `Units must be a whole number from 0 to ${formatNumber(MAX_UNIT_LIMIT)}.`,
      );
    }
    const startsAt = startsOn ? startOfUtcDay(startsOn) : undefined;
    const endsAt = endsOn ? endOfUtcDay(endsOn) : null;
    if (startsOn && !startsAt) return setFormError('Enter a valid start date.');
    if (createType === 'bonus' && !endsAt) return setFormError('A bonus needs an end date.');
    if (endsAt && new Date(endsAt).getTime() <= Date.now()) return setFormError('The end date must be in the future.');
    if (endsAt && startsAt && endsAt <= startsAt) return setFormError('The end date must be after the start date.');
    if (!reason.trim()) return setFormError('A reason is required.');

    const ok = await run(
      () =>
        subscriptionsApi.createAdjustment(userId, {
          type: createType,
          period,
          units: parsedUnits,
          ...(startsAt ? { startsAt } : {}),
          endsAt,
          reason: reason.trim(),
        }),
      createType === 'bonus' ? 'Bonus units added.' : 'Allowance override set.',
      'Could not save the adjustment.',
    );
    if (ok) {
      setCreateType(null);
      refresh();
    }
  };

  const submitRevoke = async () => {
    if (!revoking) return;
    const ok = await run(
      () => subscriptionsApi.revokeAdjustment(userId, revoking.id, revokeReason),
      'Adjustment revoked.',
      'Could not revoke the adjustment.',
    );
    if (ok) {
      setRevoking(null);
      refresh();
    }
  };

  const data = usage.data;

  return (
    <section aria-labelledby="member-allowance-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="member-allowance-heading" className="eyebrow">
          AI allowance and usage
        </h3>
        <button type="button" className="btn btn-ghost btn-sm" onClick={refresh} disabled={usage.isLoading}>
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      {usage.error ? (
        <ErrorState compact title="AI usage could not be loaded" message={usage.error} onRetry={() => void usage.reload()} />
      ) : !data ? (
        <div className="flex h-24 items-center justify-center">
          <LoadingSpinner label="Loading AI usage…" />
        </div>
      ) : (
        <>
          {data.allowance.windows.length === 0 ? (
            <p className="text-[13px] text-ink-400">
              The {data.planCode} plan has no enforced allowance limit, so this member&apos;s AI use is limited only
              by the daily request limits.
            </p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {data.allowance.windows.map((window) => {
                const percent = Math.min(100, Math.max(0, window.percentUsed));
                const warned = data.allowance.warnings.filter(
                  (w) => w.period === window.period && w.periodStart === window.periodStart,
                );
                return (
                  <div key={window.period} className="rounded-lg border border-ink-800 bg-ink-900/40 p-4">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="text-[13px] font-medium capitalize text-ink-100">{window.period}</p>
                      <p className="text-xs text-ink-400">Resets {formatDateTime(window.resetsAt)}</p>
                    </div>
                    <p className="mt-2 text-lg font-semibold text-ink-50">
                      {formatNumber(window.unitsUsed)}
                      <span className="text-[13px] font-normal text-ink-400"> / {formatNumber(window.unitLimit)} units</span>
                    </p>
                    <div
                      className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink-800"
                      role="progressbar"
                      aria-label={`${window.period} allowance used`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(percent)}
                    >
                      <div
                        className={`h-full rounded-full ${percent >= 100 ? 'bg-rose-400' : window.warningThresholds.some((t) => percent >= t) ? 'bg-amber-400' : 'bg-brand-500'}`}
                        style={{ width: `${percent}%` }}
                      />
                    </div>
                    <p className="mt-2 text-xs text-ink-400">
                      {formatNumber(window.unitsRemaining)} remaining · {Math.round(window.percentUsed)}% used
                      {warned.length > 0 ? ` · warned at ${warned.map((w) => `${w.threshold}%`).join(', ')}` : ''}
                    </p>
                  </div>
                );
              })}
            </div>
          )}

          <div className="space-y-3">
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                setAppliedRange({ ...range });
              }}
            >
              <Field label="From (UTC)" htmlFor={`${ids}-from`}>
                <input id={`${ids}-from`} type="date" className="input" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
              </Field>
              <Field label="To (UTC)" htmlFor={`${ids}-to`}>
                <input id={`${ids}-to`} type="date" className="input" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
              </Field>
              <button type="submit" className="btn btn-secondary" disabled={usage.isLoading}>
                Apply
              </button>
            </form>
            <p className="field-hint">
              Showing {formatDate(data.range.from)} to {formatDate(data.range.to)}. Empty dates mean this month; a range
              covers at most 92 days. Requests and units come from the quota ledger; provider calls, tokens and cost come
              from provider telemetry and are not reconciled with it.
            </p>

            <div className="table-shell">
              <div className="table-scroll">
                <table className="data-table min-w-[640px]">
                  <thead>
                    <tr>
                      <th scope="col" className="pl-5">Feature</th>
                      <th scope="col" className="text-right">Requests</th>
                      <th scope="col" className="text-right">Units</th>
                      <th scope="col" className="text-right">Provider calls</th>
                      <th scope="col" className="text-right">Tokens in / out</th>
                      <th scope="col" className="pr-5 text-right">Est. cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...data.byFeature, { feature: 'Total', ...data.totals }].map((row) => (
                      <tr key={row.feature} className={row.feature === 'Total' ? 'font-medium' : undefined}>
                        <td className="pl-5">{row.feature === 'Total' ? 'Total' : featureLabel(row.feature)}</td>
                        <td className="text-right">{formatNumber(row.requests)}</td>
                        <td className="text-right">{formatNumber(row.allowanceUnits)}</td>
                        <td className="text-right">
                          {formatNumber(row.providerRequests)}
                          {row.failedProviderRequests > 0 ? (
                            <span className="text-rose-300"> ({formatNumber(row.failedProviderRequests)} failed)</span>
                          ) : null}
                        </td>
                        <td className="text-right">
                          {formatNumber(row.inputTokens)} / {formatNumber(row.outputTokens)}
                        </td>
                        <td className="pr-5 text-right">{formatUsd(row.estimatedCostUsd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}

      <div className="space-y-3">
        <p className="text-[13px] font-medium text-ink-100">Adjustments</p>
        <GatedActions
          actions={[
            { label: 'Add bonus units', icon: Gift, capability: 'allowanceBonus', onAction: () => openCreate('bonus') },
            {
              label: 'Set allowance override',
              icon: SlidersHorizontal,
              capability: 'allowanceOverride',
              onAction: () => openCreate('override'),
            },
          ]}
        />
        {adjustments.error ? (
          <ErrorState compact title="Adjustments could not be loaded" message={adjustments.error} onRetry={() => void adjustments.reload()} />
        ) : !adjustments.data ? (
          <LoadingSpinner label="Loading adjustments…" />
        ) : adjustments.data.length === 0 ? (
          <p className="text-[13px] text-ink-400">No bonus or override adjustments.</p>
        ) : (
          <ul className="divide-y divide-ink-800 rounded-lg border border-ink-800">
            {adjustments.data.map((adjustment) => {
              const state = adjustmentState(adjustment, now);
              return (
                <li key={adjustment.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                  <div className="min-w-0 space-y-1">
                    <p className="text-[13px] font-medium text-ink-100">
                      {adjustment.type === 'bonus' ? `+${formatNumber(adjustment.units)}` : `= ${formatNumber(adjustment.units)}`}{' '}
                      {adjustment.period} units{' '}
                      <span className="font-normal text-ink-400">({adjustment.type})</span>
                    </p>
                    <p className="text-xs text-ink-400">
                      {formatDate(adjustment.startsAt)} → {adjustment.endsAt ? formatDate(adjustment.endsAt) : 'open-ended'} ·{' '}
                      {adjustment.reason}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant={state.variant}>{state.label}</Badge>
                    {state.live ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          setRevokeReason('');
                          setRevoking(adjustment);
                        }}
                      >
                        <Undo2 className="h-3.5 w-3.5" />
                        Revoke
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {createType ? (
        <ConfirmDialog
          isOpen
          onClose={() => !isBusy && setCreateType(null)}
          onConfirm={() => void submitCreate()}
          title={createType === 'bonus' ? 'Add bonus units' : 'Set allowance override'}
          description={
            createType === 'bonus'
              ? "Adds units to the plan's limit while the bonus is in force."
              : "Replaces the plan's limit while in force. The newest override wins; 0 units blocks AI for that window."
          }
          confirmLabel={createType === 'bonus' ? 'Add bonus' : 'Set override'}
          busyLabel="Saving…"
          isBusy={isBusy}
        >
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Window" htmlFor={`${ids}-period`}>
                <select id={`${ids}-period`} className="input" value={period} onChange={(e) => setPeriod(e.target.value as AllowancePeriod)}>
                  {ALLOWANCE_PERIODS.map((p) => (
                    <option key={p} value={p}>
                      {p === 'daily' ? 'Daily' : p === 'weekly' ? 'Weekly' : 'Monthly'}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Units" htmlFor={`${ids}-units`}>
                <input
                  id={`${ids}-units`}
                  type="number"
                  min={createType === 'bonus' ? 1 : 0}
                  max={MAX_UNIT_LIMIT}
                  step={1}
                  className="input"
                  value={units}
                  onChange={(e) => setUnits(e.target.value)}
                />
              </Field>
              <Field label="Starts (optional)" htmlFor={`${ids}-starts`} hint="Default: now. Start of day, UTC.">
                <input id={`${ids}-starts`} type="date" className="input" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
              </Field>
              <Field
                label={createType === 'bonus' ? 'Ends' : 'Ends (optional)'}
                htmlFor={`${ids}-ends`}
                hint={createType === 'bonus' ? 'End of day, UTC.' : 'Empty: open-ended. End of day, UTC.'}
              >
                <input id={`${ids}-ends`} type="date" className="input" value={endsOn} onChange={(e) => setEndsOn(e.target.value)} />
              </Field>
            </div>
            <NoteField label="Reason" value={reason} onChange={setReason} required />
            <FormError message={formError} />
          </div>
        </ConfirmDialog>
      ) : null}

      {revoking ? (
        <ConfirmDialog
          isOpen
          onClose={() => !isBusy && setRevoking(null)}
          onConfirm={() => void submitRevoke()}
          title="Revoke adjustment"
          description={`Stops this ${revoking.type} of ${formatNumber(revoking.units)} ${revoking.period} units from now on.`}
          confirmLabel="Revoke"
          busyLabel="Revoking…"
          isBusy={isBusy}
          tone="danger"
        >
          <NoteField label="Reason" value={revokeReason} onChange={setRevokeReason} />
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
