'use client';

import React, { useCallback, useId, useState } from 'react';
import { Check, Inbox, X } from 'lucide-react';
import { Panel } from '@/components/ui/Panel';
import { Badge } from '@/components/ui/Badge';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ErrorState } from '@/components/ui/ErrorState';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { subscriptionsApi } from '../api';
import { useAdminMutation } from '../hooks/useAdminMutation';
import { useAdminResource } from '../hooks/useAdminResource';
import {
  ACCESS_REQUEST_FILTERS,
  ACCESS_REQUEST_PAGE_SIZE,
  type AccessRequestFilter,
  type AccessRequestStatus,
  type AdminAccessRequest,
} from '../types';
import { buildValidity, EMPTY_VALIDITY, formatDate, formatDateTime, humanize, type ValidityDraft } from '../utils/format';
import { Field, FormError, NoteField, ValidityFields } from './FormFields';

type Decision = { kind: 'approve' | 'reject'; request: AdminAccessRequest; idempotencyKey: string };

const STATUS_TONE: Record<AccessRequestStatus, 'pending' | 'active' | 'disabled' | 'neutral'> = {
  pending: 'pending',
  approved: 'active',
  rejected: 'disabled',
  cancelled: 'neutral',
};

const FILTER_LABEL: Record<AccessRequestFilter, string> = {
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Declined',
  cancelled: 'Cancelled',
  all: 'All',
};

/** One key per opened decision: a retry of the same decision replays the first response instead of acting twice. */
function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `ar-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Members' requests for a higher plan, with approve (complimentary grant) and decline actions. */
export function AccessRequestsTab() {
  const filterId = useId();
  const [filter, setFilter] = useState<AccessRequestFilter>('pending');
  const [refresh, setRefresh] = useState(0);
  const key = `${filter}:${refresh}`;
  const firstPage = useAdminResource(
    key,
    useCallback(() => subscriptionsApi.listAccessRequests({ status: filter, limit: ACCESS_REQUEST_PAGE_SIZE }), [filter]),
  );

  // Later pages are kept with the key they belong to, so a filter change or reload never mixes lists.
  const [more, setMore] = useState<{ key: string; items: AdminAccessRequest[]; nextCursor: string | null } | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const extra = more?.key === key ? more : null;
  const items = firstPage.data ? [...firstPage.data.items, ...(extra?.items ?? [])] : [];
  const nextCursor = extra ? extra.nextCursor : (firstPage.data?.nextCursor ?? null);

  const loadMore = async () => {
    if (!nextCursor || isLoadingMore) return;
    setIsLoadingMore(true);
    setMoreError(null);
    try {
      const page = await subscriptionsApi.listAccessRequests({ status: filter, cursor: nextCursor, limit: ACCESS_REQUEST_PAGE_SIZE });
      setMore({ key, items: [...(extra?.items ?? []), ...page.items], nextCursor: page.nextCursor });
    } catch (err) {
      setMoreError(err instanceof Error ? err.message : 'More requests could not be loaded.');
    } finally {
      setIsLoadingMore(false);
    }
  };

  const { run, isBusy } = useAdminMutation();
  const [decision, setDecision] = useState<Decision | null>(null);
  const [validity, setValidity] = useState<ValidityDraft>(EMPTY_VALIDITY);
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const open = (kind: Decision['kind'], request: AdminAccessRequest) => {
    setDecision({ kind, request, idempotencyKey: newIdempotencyKey() });
    setValidity(EMPTY_VALIDITY);
    setNote('');
    setFormError(null);
  };

  const close = () => {
    if (!isBusy) setDecision(null);
  };

  const submit = async () => {
    if (!decision) return;
    setFormError(null);
    const { request, idempotencyKey } = decision;
    const planName = request.requestedPlan.name;
    let ok: boolean;
    if (decision.kind === 'approve') {
      const builtValidity = buildValidity(validity);
      if (typeof builtValidity === 'string') return setFormError(builtValidity);
      ok = await run(
        () => subscriptionsApi.approveAccessRequest(request.id, { validity: builtValidity, note }, idempotencyKey),
        `${planName} access granted to ${request.member.displayName || request.member.email}.`,
        'Could not approve the request.',
      );
    } else {
      if (!note.trim()) return setFormError('A reason is required. The member sees it in the app.');
      ok = await run(
        () => subscriptionsApi.rejectAccessRequest(request.id, note, idempotencyKey),
        'Request declined.',
        'Could not decline the request.',
      );
    }
    // A decided request may have been decided elsewhere (409), so reload either way once the dialog closes.
    if (ok) {
      setDecision(null);
      setRefresh((value) => value + 1);
    }
  };

  return (
    <Panel
      icon={<Inbox />}
      title="Access requests"
      description="Members' requests for a higher plan. Approving grants the plan as complimentary access; declining notifies the member with your reason."
      actions={
        <div className="flex items-center gap-2">
          <label htmlFor={filterId} className="text-xs text-ink-400">
            Status
          </label>
          <select
            id={filterId}
            className="input py-1.5 text-[13px]"
            value={filter}
            onChange={(event) => setFilter(event.target.value as AccessRequestFilter)}
          >
            {ACCESS_REQUEST_FILTERS.map((value) => (
              <option key={value} value={value}>
                {FILTER_LABEL[value]}
              </option>
            ))}
          </select>
        </div>
      }
    >
      {firstPage.error ? (
        <ErrorState
          compact
          title="Access requests could not be loaded"
          message={firstPage.error}
          onRetry={() => void firstPage.reload()}
          isRetrying={firstPage.isLoading}
        />
      ) : !firstPage.data ? (
        <LoadingSpinner label="Loading access requests…" />
      ) : items.length === 0 ? (
        <p className="text-[13px] text-ink-400">
          {filter === 'pending' ? 'No pending requests.' : `No ${FILTER_LABEL[filter].toLowerCase()} requests.`}
        </p>
      ) : (
        <div className="space-y-3">
          <div className="table-shell">
            <div className="table-scroll">
              <table className="data-table min-w-[760px]">
                <thead>
                  <tr>
                    <th scope="col" className="pl-5">Requested</th>
                    <th scope="col">Member</th>
                    <th scope="col">Plan</th>
                    <th scope="col">Message</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="pr-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((request) => (
                    <tr key={request.id}>
                      <td className="whitespace-nowrap pl-5 text-xs">{formatDateTime(request.createdAt)}</td>
                      <td>
                        <p className="font-medium text-ink-100">{request.member.displayName || '—'}</p>
                        <p className="text-xs text-ink-400">{request.member.email}</p>
                      </td>
                      <td className="text-xs text-ink-300">
                        {humanize(request.currentPlanCode)} → <span className="text-ink-100">{request.requestedPlan.name}</span>
                      </td>
                      <td className="max-w-[260px] text-xs text-ink-300">
                        <p className="whitespace-pre-line break-words">{request.message ?? '—'}</p>
                        {request.decisionNote ? (
                          <p className="mt-1 text-ink-400">
                            {request.status === 'rejected' ? 'Reason' : 'Note'}: {request.decisionNote}
                          </p>
                        ) : null}
                      </td>
                      <td>
                        <Badge variant={STATUS_TONE[request.status]}>{humanize(request.status === 'rejected' ? 'declined' : request.status)}</Badge>
                        {request.decidedAt ? (
                          <p className="mt-1 whitespace-nowrap text-xs text-ink-400">{formatDate(request.decidedAt)}</p>
                        ) : null}
                      </td>
                      <td className="pr-5">
                        {request.status === 'pending' ? (
                          <div className="flex justify-end gap-2">
                            <button type="button" className="btn btn-sm btn-primary" onClick={() => open('approve', request)}>
                              <Check className="h-3.5 w-3.5" />
                              Approve
                            </button>
                            <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => open('reject', request)}>
                              <X className="h-3.5 w-3.5" />
                              Decline
                            </button>
                          </div>
                        ) : (
                          <p className="text-right text-xs text-ink-500">—</p>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          {moreError ? <FormError message={moreError} /> : null}
          {nextCursor ? (
            <button type="button" className="btn btn-secondary btn-sm" disabled={isLoadingMore} onClick={() => void loadMore()}>
              {isLoadingMore ? 'Loading…' : 'Load more'}
            </button>
          ) : null}
        </div>
      )}

      {decision ? (
        <ConfirmDialog
          isOpen
          onClose={close}
          onConfirm={() => void submit()}
          title={decision.kind === 'approve' ? `Approve ${decision.request.requestedPlan.name} access` : 'Decline request'}
          description={
            decision.kind === 'approve'
              ? `Grants ${decision.request.requestedPlan.name} to ${decision.request.member.email} as complimentary access from now (a lower complimentary plan is upgraded). The member is notified.`
              : `${decision.request.member.email} is notified that the request was declined and sees your reason in the app.`
          }
          confirmLabel={decision.kind === 'approve' ? 'Approve' : 'Decline'}
          busyLabel={decision.kind === 'approve' ? 'Approving…' : 'Declining…'}
          isBusy={isBusy}
          tone={decision.kind === 'approve' ? 'primary' : 'danger'}
        >
          <div className="space-y-4">
            {decision.request.message ? (
              <Field label="Member's message" htmlFor={`${filterId}-message`}>
                <p id={`${filterId}-message`} className="whitespace-pre-line text-[13px] text-ink-200">
                  {decision.request.message}
                </p>
              </Field>
            ) : null}
            {decision.kind === 'approve' ? <ValidityFields value={validity} onChange={setValidity} /> : null}
            <NoteField
              label={decision.kind === 'approve' ? 'Internal note' : 'Reason shown to the member'}
              value={note}
              onChange={setNote}
              required={decision.kind === 'reject'}
            />
            <FormError message={formError} />
          </div>
        </ConfirmDialog>
      ) : null}
    </Panel>
  );
}
