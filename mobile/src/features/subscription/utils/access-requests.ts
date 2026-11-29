import type { AccessRequest, AccessRequestStatus } from '../types/subscription';
import type { StatusTone } from './subscription-format';

const STATUS_PILL: Record<AccessRequestStatus, { text: string; tone: StatusTone }> = {
  pending: { text: 'Pending', tone: 'warn' },
  approved: { text: 'Approved', tone: 'good' },
  rejected: { text: 'Declined', tone: 'neutral' },
  cancelled: { text: 'Cancelled', tone: 'neutral' },
};

export function accessRequestPill(status: AccessRequestStatus): { text: string; tone: StatusTone } {
  return STATUS_PILL[status] ?? { text: status, tone: 'neutral' };
}

/** The server allows at most one pending request per member. */
export function pendingRequest(items: readonly AccessRequest[] | null | undefined): AccessRequest | null {
  return items?.find((r) => r.status === 'pending') ?? null;
}

/**
 * True when a request was approved after `sinceMs` (when the entitlement was last read), so the cached plan and
 * allowance are out of date. A missing `sinceMs` means nothing is cached, so there is nothing to refresh.
 */
export function approvedSince(items: readonly AccessRequest[] | null | undefined, sinceMs: number | null | undefined): boolean {
  if (!items || !sinceMs) return false;
  return items.some((r) => r.status === 'approved' && r.decidedAt != null && Date.parse(r.decidedAt) > sinceMs);
}

/** A higher tier than the member's current plan can be requested; the default (free) plan never can. */
export function isRequestable(plan: { tierRank: number; isDefault: boolean }, currentTierRank: number | null): boolean {
  return !plan.isDefault && currentTierRank != null && plan.tierRank > currentTierRank;
}

/** One key per submission attempt (8-255 of `A-Za-z0-9_-.:`), reused when the same submission is retried. */
export function newIdempotencyKey(now: number = Date.now(), random: () => number = Math.random): string {
  const part = () => Math.floor(random() * 0x100000000).toString(36);
  return `ar-${now.toString(36)}-${part()}${part()}`;
}

/** The server's `details.reason` for a refused request, if any. */
export function accessRequestErrorReason(error: unknown): string | null {
  const reason = (error as { response?: { data?: { error?: { details?: { reason?: unknown } } } } } | null)?.response
    ?.data?.error?.details?.reason;
  return typeof reason === 'string' ? reason : null;
}

const REASON_COPY: Record<string, string> = {
  request_pending: 'You already have a request waiting for review.',
  not_an_upgrade: 'This plan isn’t an upgrade from your current plan.',
  plan_not_requestable: 'This plan can’t be requested right now.',
  provider_managed: 'Your current plan is managed by your app store subscription.',
  not_pending: 'This request has already been reviewed.',
};

export function accessRequestErrorMessage(error: unknown, fallback: string): string {
  const reason = accessRequestErrorReason(error);
  if (reason && REASON_COPY[reason]) return REASON_COPY[reason];
  const userMessage = (error as { userMessage?: unknown } | null)?.userMessage;
  return typeof userMessage === 'string' && userMessage ? userMessage : fallback;
}
