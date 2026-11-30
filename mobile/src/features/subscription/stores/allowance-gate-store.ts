import { create } from 'zustand';
import type { AiUsage, AllowancePeriod, AllowanceWindow, PlanCode } from '../types/subscription';
import { isExhausted, remainingUnits } from '../utils/subscription-format';

/** A refusal reported by the server (AI_ALLOWANCE_EXCEEDED details), recorded when it was received. */
export type AllowanceBlock = {
  /** Epoch ms when the refusal arrived; server usage fetched after this supersedes the block. */
  at: number;
  action: string | null;
  period: AllowancePeriod | null;
  planCode: PlanCode | null;
  unitLimit: number | null;
  unitsUsed: number | null;
  periodStart: string | null;
  resetsAt: string | null;
};

/** Without a reset time (no details), a block holds only until usage is re-read or this long passes. */
export const UNKNOWN_RESET_BLOCK_MS = 60_000;

/**
 * A daily AI limit refusal (AI_QUOTA_EXCEEDED). The daily limit is a fair-use cap set in app settings, the same on
 * every plan, so an upgrade does not lift it; only its reset (00:00 UTC) does.
 */
export type DailyLimitBlock = { at: number; scope: 'feature' | 'total' | null; resetsAt: string };

type AllowanceGateState = {
  block: AllowanceBlock | null;
  dailyBlock: DailyLimitBlock | null;
  sheetOpen: boolean;
  reportExceeded: (details: unknown, at?: number) => void;
  reportDailyLimit: (details: unknown, at?: number) => void;
  clearDaily: () => void;
  openSheet: () => void;
  closeSheet: () => void;
  clear: () => void;
};

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Reads the AI_ALLOWANCE_EXCEEDED `details` object defensively; any field may be missing. */
export function blockFromDetails(details: unknown, at: number): AllowanceBlock {
  const d = (typeof details === 'object' && details !== null ? details : {}) as Record<string, unknown>;
  const period = d.period === 'daily' || d.period === 'weekly' || d.period === 'monthly' ? d.period : null;
  return {
    at,
    action: str(d.action),
    period,
    planCode: str(d.planCode) as PlanCode | null,
    unitLimit: num(d.unitLimit),
    unitsUsed: num(d.unitsUsed),
    periodStart: str(d.periodStart),
    resetsAt: str(d.resetsAt),
  };
}

/** Reads AI_QUOTA_EXCEEDED `details`; without a usable `resetsAt` the block lasts until the next 00:00 UTC. */
export function dailyBlockFromDetails(details: unknown, at: number): DailyLimitBlock {
  const d = (typeof details === 'object' && details !== null ? details : {}) as Record<string, unknown>;
  const scope = d.scope === 'feature' || d.scope === 'total' ? d.scope : null;
  const sent = str(d.resetsAt);
  const resetsAt =
    sent && Number.isFinite(Date.parse(sent)) && Date.parse(sent) > at
      ? sent
      : new Date(Math.floor(at / 86_400_000) * 86_400_000 + 86_400_000).toISOString();
  return { at, scope, resetsAt };
}

/** A daily limit refusal that has not reset yet. */
export function isDailyLimitActive(block: DailyLimitBlock | null, now: number = Date.now()): boolean {
  return !!block && Date.parse(block.resetsAt) > now;
}

export function blockExpiresAt(block: AllowanceBlock): number {
  const reset = block.resetsAt ? Date.parse(block.resetsAt) : NaN;
  return Number.isFinite(reset) ? reset : block.at + UNKNOWN_RESET_BLOCK_MS;
}

/** The refused window as an AllowanceWindow for the upgrade sheet, or null when the server sent no window. */
export function blockWindow(block: AllowanceBlock | null): AllowanceWindow | null {
  if (!block?.period || !block.resetsAt) return null;
  return {
    period: block.period,
    periodStart: block.periodStart ?? block.resetsAt,
    resetsAt: block.resetsAt,
    unitLimit: block.unitLimit,
    unitsUsed: block.unitsUsed ?? block.unitLimit ?? 0,
    unitsRemaining: 0,
    exhausted: true,
  };
}

const COACH_ACTION = 'coach_chat';

export type CoachGate = { blocked: boolean; period: AllowancePeriod | null; resetsAt: string | null; stale: boolean };

/**
 * Whether Coach may send. Server usage read after the last refusal decides (a window that cannot cover one coach
 * request blocks until it resets), so an upgrade or a reset seen on refresh restores access. Before that, a coach
 * refusal blocks until its reset time. `stale` says the block should be dropped.
 */
export function coachGate({
  block,
  usage,
  usageFetchedAt,
  now,
}: {
  block: AllowanceBlock | null;
  usage: AiUsage | null;
  usageFetchedAt: number;
  now: number;
}): CoachGate {
  if (usage && (!block || usageFetchedAt >= block.at)) {
    // Missing weights leave the decision to the server; never invent a local allowance cost.
    const weight = usage.featureWeights?.find((f) => f.feature === COACH_ACTION)?.units;
    const limiting = usage.windows.filter(
      (w) =>
        w.unitLimit != null &&
        Date.parse(w.resetsAt) > now &&
        (isExhausted(w) || (weight != null && (remainingUnits(w) ?? Infinity) < weight)),
    );
    const last = limiting.reduce<AllowanceWindow | null>(
      (acc, w) => (!acc || Date.parse(w.resetsAt) > Date.parse(acc.resetsAt) ? w : acc),
      null,
    );
    return { blocked: !!last, period: last?.period ?? null, resetsAt: last?.resetsAt ?? null, stale: !!block };
  }
  if (!block) return { blocked: false, period: null, resetsAt: null, stale: false };
  const active = blockExpiresAt(block) > now;
  const forCoach = block.action == null || block.action === COACH_ACTION;
  return {
    blocked: active && forCoach,
    period: block.period,
    resetsAt: block.resetsAt,
    stale: !active,
  };
}

/** A coach refusal that is still in force, for callers without usage data (the store's send guard). */
export function isCoachBlockedLocally(block: AllowanceBlock | null, now: number = Date.now()): boolean {
  return coachGate({ block, usage: null, usageFetchedAt: 0, now }).blocked;
}

export const useAllowanceGateStore = create<AllowanceGateState>((set) => ({
  block: null,
  dailyBlock: null,
  sheetOpen: false,
  reportExceeded: (details, at = Date.now()) => set({ block: blockFromDetails(details, at), sheetOpen: true }),
  reportDailyLimit: (details, at = Date.now()) => set({ dailyBlock: dailyBlockFromDetails(details, at) }),
  clearDaily: () => set({ dailyBlock: null }),
  openSheet: () => set({ sheetOpen: true }),
  closeSheet: () => set({ sheetOpen: false }),
  clear: () => set({ block: null }),
}));
