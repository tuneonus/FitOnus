'use client';

import React, { useId, useState } from 'react';
import Link from 'next/link';
import { Gauge, Info, Pencil, Scale, Trash2 } from 'lucide-react';
import { Panel } from '@/components/ui/Panel';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ErrorState } from '@/components/ui/ErrorState';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { subscriptionsApi } from '../api';
import { ALLOWANCE_RULES } from '../constants';
import { useAdminMutation } from '../hooks/useAdminMutation';
import { useAdminResource } from '../hooks/useAdminResource';
import {
  AI_ACTIONS,
  ALLOWANCE_PERIODS,
  MAX_FEATURE_WEIGHT,
  MAX_UNIT_LIMIT,
  type AiAction,
  type AllowancePeriod,
  type AllowancePolicy,
  type SubscriptionPlan,
} from '../types';
import { featureLabel, formatDate, formatNumber, parseThresholds, parseWholeNumber } from '../utils/format';
import { Field, FormError } from './FormFields';

interface PolicyTarget {
  plan: SubscriptionPlan;
  period: AllowancePeriod;
  policy: AllowancePolicy | null;
}

function AllowancePoliciesPanel() {
  const catalogue = useAdminResource('plans', subscriptionsApi.getPlans);
  const { run, isBusy } = useAdminMutation();
  const ids = useId();
  const [editing, setEditing] = useState<PolicyTarget | null>(null);
  const [removing, setRemoving] = useState<PolicyTarget | null>(null);
  const [limit, setLimit] = useState('');
  const [thresholds, setThresholds] = useState('');
  const [isEnforced, setIsEnforced] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const openEdit = (target: PolicyTarget) => {
    setEditing(target);
    setLimit(target.policy ? String(target.policy.unitLimit) : '');
    setThresholds((target.policy?.warningThresholds ?? []).join(', '));
    setIsEnforced(target.policy?.isEnforced ?? false);
    setFormError(null);
  };

  const save = async () => {
    if (!editing) return;
    const unitLimit = parseWholeNumber(limit, 0, MAX_UNIT_LIMIT);
    if (unitLimit === null) return setFormError(`The limit must be a whole number from 0 to ${formatNumber(MAX_UNIT_LIMIT)}.`);
    const warningThresholds = parseThresholds(thresholds);
    if (typeof warningThresholds === 'string') return setFormError(warningThresholds);
    const ok = await run(
      () => subscriptionsApi.setAllowancePolicy(editing.plan.code, editing.period, { unitLimit, warningThresholds, isEnforced }),
      `${editing.plan.name} ${editing.period} allowance saved.`,
      'Could not save the allowance policy.',
    );
    if (ok) {
      setEditing(null);
      void catalogue.reload();
    }
  };

  const remove = async () => {
    if (!removing) return;
    const ok = await run(
      () => subscriptionsApi.removeAllowancePolicy(removing.plan.code, removing.period),
      `${removing.plan.name} ${removing.period} limit removed.`,
      'Could not remove the allowance policy.',
    );
    if (ok) {
      setRemoving(null);
      void catalogue.reload();
    }
  };

  return (
    <Panel
      icon={<Gauge />}
      title="Allowance policies"
      description="Daily, weekly and monthly allowances and enforcement switches. Disabling a limit preserves consumption tracking, including monthly analytics."
    >
      {catalogue.error ? (
        <ErrorState compact title="Plans could not be loaded" message={catalogue.error} onRetry={() => void catalogue.reload()} />
      ) : !catalogue.data ? (
        <LoadingSpinner label="Loading plans…" />
      ) : (
        <div className="table-shell">
          <div className="table-scroll">
            <table className="data-table min-w-[520px]">
              <thead>
                <tr>
                  <th scope="col" className="pl-5">Plan</th>
                  <th scope="col">Window</th>
                  <th scope="col" className="text-right">Limit</th>
                  <th scope="col">Warnings</th>
                  <th scope="col">Enforcement</th>
                  <th scope="col" className="pr-5 text-right">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {catalogue.data.flatMap(({ plan, allowancePolicies }) =>
                  ALLOWANCE_PERIODS.map((period) => {
                    const policy = allowancePolicies.find((p) => p.period === period && p.isActive) ?? null;
                    const target = { plan, period, policy };
                    return (
                      <tr key={`${plan.code}:${period}`}>
                        <td className="pl-5 font-medium text-ink-100">{period === 'daily' ? plan.name : ''}</td>
                        <td className="capitalize">{period}</td>
                        <td className="text-right">{policy ? `${formatNumber(policy.unitLimit)} units` : 'No limit'}</td>
                        <td className="text-xs text-ink-300">{policy ? policy.warningThresholds.map((t) => `${t}%`).join(', ') : '—'}</td>
                        <td className="text-xs text-ink-300">{policy?.isEnforced ? 'Enforced' : 'Tracking only'}</td>
                        <td className="pr-5 text-right">
                          <div className="inline-flex gap-1">
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => openEdit(target)}
                              aria-label={`${policy ? 'Edit' : 'Set'} ${plan.name} ${period} limit`}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              {policy ? 'Edit' : 'Set'}
                            </button>
                            {policy ? (
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm btn-icon"
                                onClick={() => setRemoving(target)}
                                aria-label={`Remove ${plan.name} ${period} limit`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  }),
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {editing ? (
        <ConfirmDialog
          isOpen
          onClose={() => !isBusy && setEditing(null)}
          onConfirm={() => void save()}
          title={`${editing.plan.name}: ${editing.period} allowance`}
          description="Applies to every member on this plan from their next request. The previous policy is kept as history."
          confirmLabel="Save policy"
          busyLabel="Saving…"
          isBusy={isBusy}
        >
          <div className="space-y-4">
            <Field label="Unit limit" htmlFor={`${ids}-limit`} hint="0 blocks AI when enforcement is enabled.">
              <input
                id={`${ids}-limit`}
                type="number"
                min={0}
                max={MAX_UNIT_LIMIT}
                step={1}
                className="input"
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
              />
            </Field>
            <label className="flex items-center gap-2 text-sm text-ink-100" htmlFor={`${ids}-enforced`}>
              <input id={`${ids}-enforced`} type="checkbox" checked={isEnforced} onChange={(e) => setIsEnforced(e.target.checked)} />
              Enforce this allowance limit
            </label>
            <p className="field-hint">When off, consumption is still recorded. Overrides cannot enable a disabled period.</p>
            <Field label="Warning thresholds (%)" htmlFor={`${ids}-thresholds`} hint="Comma-separated whole percentages from 1 to 100, stored with this policy.">
              <input id={`${ids}-thresholds`} className="input" value={thresholds} onChange={(e) => setThresholds(e.target.value)} />
            </Field>
            <FormError message={formError} />
          </div>
        </ConfirmDialog>
      ) : null}

      <ConfirmDialog
        isOpen={removing !== null}
        onClose={() => !isBusy && setRemoving(null)}
        onConfirm={() => void remove()}
        title="Remove allowance limit"
        description={
          removing
            ? `Members on ${removing.plan.name} will have no ${removing.period} unit limit. Daily request limits still apply.`
            : undefined
        }
        confirmLabel="Remove limit"
        busyLabel="Removing…"
        isBusy={isBusy}
        tone="danger"
      />
    </Panel>
  );
}

function FeatureWeightsPanel() {
  const weights = useAdminResource('feature-weights', subscriptionsApi.getFeatureWeights);
  const { run, isBusy } = useAdminMutation();
  const fieldId = useId();
  const [editing, setEditing] = useState<AiAction | null>(null);
  const [units, setUnits] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const active = (action: AiAction) => weights.data?.find((w) => w.action === action && w.isActive) ?? null;
  const previous = (action: AiAction) => weights.data?.filter((w) => w.action === action && !w.isActive).length ?? 0;

  const save = async () => {
    if (!editing) return;
    const parsed = parseWholeNumber(units, 0, MAX_FEATURE_WEIGHT);
    if (parsed === null) return setFormError(`Units must be a whole number from 0 to ${MAX_FEATURE_WEIGHT}.`);
    const ok = await run(
      () => subscriptionsApi.setFeatureWeight(editing, parsed),
      `${featureLabel(editing)} now costs ${parsed} unit${parsed === 1 ? '' : 's'}.`,
      'Could not save the feature weight.',
    );
    if (ok) {
      setEditing(null);
      void weights.reload();
    }
  };

  return (
    <Panel icon={<Scale />} title="Feature weights" description="How many units each AI feature costs per request.">
      {weights.error ? (
        <ErrorState compact title="Feature weights could not be loaded" message={weights.error} onRetry={() => void weights.reload()} />
      ) : !weights.data ? (
        <LoadingSpinner label="Loading feature weights…" />
      ) : (
        <ul className="divide-y divide-ink-800">
          {AI_ACTIONS.map((action) => {
            const weight = active(action);
            const history = previous(action);
            return (
              <li key={action} className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <p className="text-[13px] font-medium text-ink-100">{featureLabel(action)}</p>
                  <p className="text-xs text-ink-400">
                    {weight ? `Since ${formatDate(weight.createdAt)}` : 'No weight set'}
                    {history > 0 ? ` · ${history} previous value${history === 1 ? '' : 's'}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold text-ink-50">{weight ? `${weight.units} units` : '—'}</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    aria-label={`Edit ${featureLabel(action)} weight`}
                    onClick={() => {
                      setEditing(action);
                      setUnits(weight ? String(weight.units) : '');
                      setFormError(null);
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Edit
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {editing ? (
        <ConfirmDialog
          isOpen
          onClose={() => !isBusy && setEditing(null)}
          onConfirm={() => void save()}
          title={`${featureLabel(editing)} weight`}
          description="Applies from the next request. Units already counted are not recalculated."
          confirmLabel="Save weight"
          busyLabel="Saving…"
          isBusy={isBusy}
        >
          <div className="space-y-4">
            <Field label="Units per request" htmlFor={fieldId} hint={`0 to ${MAX_FEATURE_WEIGHT}. Exhausted enforced windows block AI even at a weight of 0.`}>
              <input
                id={fieldId}
                type="number"
                min={0}
                max={MAX_FEATURE_WEIGHT}
                step={1}
                className="input"
                value={units}
                onChange={(e) => setUnits(e.target.value)}
              />
            </Field>
            <FormError message={formError} />
          </div>
        </ConfirmDialog>
      ) : null}
    </Panel>
  );
}

export function AllowancesTab() {
  return (
    <div className="space-y-6">
      <div className="grid gap-6 xl:grid-cols-[3fr_2fr]">
        <AllowancePoliciesPanel />
        <FeatureWeightsPanel />
      </div>

      <Panel
        icon={<Info />}
        title="How allowances work"
        description="Approved rules, for reference. Limits and weights above load from the server."
      >
        <dl className="divide-y divide-ink-800">
          {ALLOWANCE_RULES.map((rule) => (
            <div key={rule.label} className="grid gap-1 py-3 first:pt-0 last:pb-0 sm:grid-cols-[150px_1fr] sm:gap-4">
              <dt className="text-xs font-medium text-ink-400">{rule.label}</dt>
              <dd className="text-[13px] text-ink-100">{rule.detail}</dd>
            </div>
          ))}
        </dl>
        <p className="field-hint mt-4">
          The daily request limits are already live:{' '}
          <Link href="/settings" className="link">
            Settings → AI
          </Link>
          .
        </p>
      </Panel>
    </div>
  );
}
