'use client';

import React, { useCallback } from 'react';
import { ErrorState } from '@/components/ui/ErrorState';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { Badge } from '@/components/ui/Badge';
import { subscriptionsApi } from '../api';
import { useAdminResource } from '../hooks/useAdminResource';
import type { SubscriptionEvent } from '../types';
import { formatDate, formatDateTime, formatMoney, humanize } from '../utils/format';

const describeEvent = (event: SubscriptionEvent) => {
  const parts: string[] = [];
  if (event.fromPlanCode !== event.toPlanCode && (event.fromPlanCode || event.toPlanCode)) {
    parts.push(`${event.fromPlanCode ?? '—'} → ${event.toPlanCode ?? '—'}`);
  } else if (event.toPlanCode) {
    parts.push(event.toPlanCode);
  }
  if (event.fromStatus !== event.toStatus && event.toStatus) {
    parts.push(`${event.fromStatus ? humanize(event.fromStatus) : '—'} → ${humanize(event.toStatus)}`);
  }
  if (event.toExpiresAt && event.fromExpiresAt !== event.toExpiresAt) {
    parts.push(`expires ${formatDate(event.toExpiresAt)}`);
  }
  return parts.join(' · ');
};

/**
 * A member's subscription events (latest 100) and billing records (latest 100) from the admin subscription API.
 * `refreshKey` changes after a write so the history reloads.
 */
export function MemberHistory({ userId, refreshKey = 0 }: { userId: string; refreshKey?: number }) {
  const history = useAdminResource(
    `${userId}:${refreshKey}`,
    useCallback(() => subscriptionsApi.getHistory(userId), [userId]),
  );

  if (history.error) {
    return (
      <ErrorState compact title="History could not be loaded" message={history.error} onRetry={() => void history.reload()} />
    );
  }
  if (!history.data) return <LoadingSpinner label="Loading history…" />;

  const { events, billingRecords } = history.data;

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <p className="text-[13px] font-medium text-ink-100">Subscription events</p>
        {events.length === 0 ? (
          <p className="text-[13px] text-ink-400">No subscription events.</p>
        ) : (
          <div className="table-shell">
            <div className="table-scroll">
              <table className="data-table min-w-[620px]">
                <thead>
                  <tr>
                    <th scope="col" className="pl-5">When</th>
                    <th scope="col">Event</th>
                    <th scope="col">Change</th>
                    <th scope="col">By</th>
                    <th scope="col" className="pr-5">Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((event) => (
                    <tr key={event.id}>
                      <td className="whitespace-nowrap pl-5 text-xs">{formatDateTime(event.occurredAt)}</td>
                      <td>
                        <Badge variant="neutral" plain>
                          {humanize(event.eventType)}
                        </Badge>
                      </td>
                      <td className="text-xs text-ink-300">{describeEvent(event) || '—'}</td>
                      <td className="text-xs text-ink-300">{humanize(event.actorType)}</td>
                      <td className="pr-5 text-xs text-ink-300">{event.reason ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      <div className="space-y-2">
        <p className="text-[13px] font-medium text-ink-100">Billing records</p>
        {billingRecords.length === 0 ? (
          <p className="text-[13px] text-ink-400">No billing records.</p>
        ) : (
          <div className="table-shell">
            <div className="table-scroll">
              <table className="data-table min-w-[620px]">
                <thead>
                  <tr>
                    <th scope="col" className="pl-5">When</th>
                    <th scope="col">Type</th>
                    <th scope="col">Plan</th>
                    <th scope="col">Period</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="pr-5 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {billingRecords.map((record) => (
                    <tr key={record.id}>
                      <td className="whitespace-nowrap pl-5 text-xs">{formatDateTime(record.occurredAt)}</td>
                      <td>{humanize(record.recordType)}</td>
                      <td className="text-xs text-ink-300">{record.planCode ?? '—'}</td>
                      <td className="whitespace-nowrap text-xs text-ink-300">
                        {record.periodStart && record.periodEnd
                          ? `${formatDate(record.periodStart)} – ${formatDate(record.periodEnd)}`
                          : '—'}
                      </td>
                      <td className="text-xs text-ink-300">{humanize(record.status)}</td>
                      <td className="pr-5 text-right">
                        {formatMoney(record.amountMinor, record.currency)}
                        {record.refundedMinor > 0 ? (
                          <span className="block text-xs text-ink-400">
                            {formatMoney(record.refundedMinor, record.currency)} refunded
                          </span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
