import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AxiosError, type AxiosAdapter } from 'axios';
import {
  UNKNOWN_RESET_BLOCK_MS,
  blockFromDetails,
  blockWindow,
  coachGate,
  dailyBlockFromDetails,
  isCoachBlockedLocally,
  isDailyLimitActive,
  useAllowanceGateStore,
} from '../src/features/subscription/stores/allowance-gate-store';
import type { AiUsage, AllowanceWindow } from '../src/features/subscription/types/subscription';
import { apiClient } from '../src/services/api-client';
import { useCoachStore } from '../src/features/ai-coach/store/coachStore';
import { CoachApi } from '../src/features/ai-coach/services/coach-api';
import { coachLimitNotice, limitAction } from '../src/features/subscription/utils/limit-notice';
import type { SubscriptionPlan } from '../src/features/subscription/types/subscription';
import { formatResetWhen, formatUpdatedAgo } from '../src/features/subscription/utils/subscription-format';

const NOW = Date.parse('2026-11-27T09:00:00Z');
const RESET = '2026-11-30T00:00:00.000Z';
const DETAILS = {
  scope: 'allowance',
  period: 'weekly',
  planCode: 'plus',
  action: 'coach_chat',
  unitLimit: 100,
  unitsUsed: 100,
  unitsRequired: 1,
  periodStart: '2026-11-23',
  resetsAt: RESET,
};

const win = (over: Partial<AllowanceWindow>): AllowanceWindow => ({
  period: 'weekly',
  periodStart: '2026-11-23',
  resetsAt: RESET,
  unitLimit: 100,
  unitsUsed: 10,
  unitsRemaining: 90,
  exhausted: false,
  warningThresholds: [80, 90, 100],
  ...over,
});
const usage = (windows: AllowanceWindow[], coachUnits = 1): AiUsage => ({
  windows,
  featureWeights: [{ feature: 'coach_chat', units: coachUnits }],
  byFeature: [],
});

describe('AI allowance refusal details', () => {
  it('reads AI_ALLOWANCE_EXCEEDED details and tolerates missing fields', () => {
    const b = blockFromDetails(DETAILS, NOW);
    assert.equal(b.period, 'weekly');
    assert.equal(b.resetsAt, RESET);
    assert.equal(b.action, 'coach_chat');
    assert.equal(b.planCode, 'plus');
    const empty = blockFromDetails(undefined, NOW);
    assert.deepEqual([empty.period, empty.resetsAt, empty.action], [null, null, null]);
  });

  it('turns the refused window into the upgrade sheet window', () => {
    const w = blockWindow(blockFromDetails(DETAILS, NOW))!;
    assert.equal(w.exhausted, true);
    assert.equal(w.unitsUsed, 100);
    assert.equal(blockWindow(blockFromDetails({}, NOW)), null);
  });
});

describe('Coach allowance gate', () => {
  const block = blockFromDetails(DETAILS, NOW);

  it('blocks Coach after a refusal until the window resets', () => {
    assert.equal(coachGate({ block, usage: null, usageFetchedAt: 0, now: NOW }).blocked, true);
    const after = coachGate({ block, usage: null, usageFetchedAt: 0, now: Date.parse(RESET) + 1 });
    assert.equal(after.blocked, false);
    assert.equal(after.stale, true);
  });

  it('does not block Coach for another feature’s refusal', () => {
    const other = blockFromDetails({ ...DETAILS, action: 'workout_generator' }, NOW);
    assert.equal(coachGate({ block: other, usage: null, usageFetchedAt: 0, now: NOW }).blocked, false);
  });

  it('holds a refusal without a reset time only briefly', () => {
    const bare = blockFromDetails({}, NOW);
    assert.equal(isCoachBlockedLocally(bare, NOW + 1_000), true);
    assert.equal(isCoachBlockedLocally(bare, NOW + UNKNOWN_RESET_BLOCK_MS + 1), false);
  });

  it('restores access when usage refreshed after the refusal shows room (upgrade or grant)', () => {
    const g = coachGate({ block, usage: usage([win({ unitLimit: 500, unitsUsed: 100 })]), usageFetchedAt: NOW + 1, now: NOW + 2 });
    assert.equal(g.blocked, false);
    assert.equal(g.stale, true);
  });

  it('keeps the refusal while the cached usage predates it', () => {
    const g = coachGate({ block, usage: usage([win({})]), usageFetchedAt: NOW - 1, now: NOW });
    assert.equal(g.blocked, true);
  });

  it('blocks from server usage alone and lifts at the reset', () => {
    const full = usage([win({ unitsUsed: 100, unitsRemaining: 0, exhausted: true }), win({ period: 'monthly', unitLimit: null, unitsRemaining: null, resetsAt: '2026-12-01T00:00:00.000Z' })]);
    const g = coachGate({ block: null, usage: full, usageFetchedAt: NOW, now: NOW });
    assert.deepEqual([g.blocked, g.period, g.resetsAt], [true, 'weekly', RESET]);
    assert.equal(coachGate({ block: null, usage: full, usageFetchedAt: NOW, now: Date.parse(RESET) }).blocked, false);
  });

  it('blocks insufficient requests and exhausted allowances, including zero-weight requests', () => {
    const low = [win({ unitsUsed: 99, unitsRemaining: 1, exhausted: false })];
    assert.equal(coachGate({ block: null, usage: usage(low, 2), usageFetchedAt: NOW, now: NOW }).blocked, true);
    assert.equal(coachGate({ block: null, usage: usage(low, 1), usageFetchedAt: NOW, now: NOW }).blocked, false);
    const zero = [win({ unitLimit: 0, unitsUsed: 0, unitsRemaining: 0, exhausted: true })];
    assert.equal(coachGate({ block: null, usage: usage(zero, 0), usageFetchedAt: NOW, now: NOW }).blocked, true);
  });
});

describe('Allowance refusal handling', () => {
  beforeEach(() => {
    useAllowanceGateStore.setState({ block: null, sheetOpen: false });
    // The AI backend is awake in these tests: no warm-up request through the test adapter.
    CoachApi.warmUp = async () => true;
  });

  it('opens the upgrade sheet when the API refuses with AI_ALLOWANCE_EXCEEDED', async () => {
    const original = apiClient.defaults.adapter;
    const adapter: AxiosAdapter = async (config) => {
      const response = {
        status: 429,
        statusText: '429',
        headers: {},
        config,
        data: { success: false, error: { code: 'AI_ALLOWANCE_EXCEEDED', message: 'used', details: DETAILS } },
      };
      throw new AxiosError('used', 'ERR_BAD_REQUEST', config, null, response as never);
    };
    apiClient.defaults.adapter = adapter;
    try {
      await assert.rejects(apiClient.post('/ai/meal-photo', {}));
    } finally {
      apiClient.defaults.adapter = original;
    }
    const { block, sheetOpen } = useAllowanceGateStore.getState();
    assert.equal(sheetOpen, true);
    assert.equal(block?.resetsAt, RESET);
    assert.equal(block?.action, 'coach_chat');
  });

  it('does not open the sheet for the daily AI_QUOTA_EXCEEDED limit', async () => {
    const original = apiClient.defaults.adapter;
    apiClient.defaults.adapter = async (config) => {
      const response = { status: 429, statusText: '429', headers: {}, config, data: { success: false, error: { code: 'AI_QUOTA_EXCEEDED' } } };
      throw new AxiosError('daily', 'ERR_BAD_REQUEST', config, null, response as never);
    };
    try {
      await assert.rejects(apiClient.post('/ai/meal-photo', {}));
    } finally {
      apiClient.defaults.adapter = original;
    }
    assert.equal(useAllowanceGateStore.getState().sheetOpen, false);
  });

  it('blocks Coach submission at the limit and offers the upgrade instead', () => {
    useCoachStore.setState({ messages: [], busy: false });
    useAllowanceGateStore.getState().reportExceeded({ ...DETAILS, resetsAt: new Date(Date.now() + 3_600_000).toISOString() });
    useAllowanceGateStore.getState().closeSheet();
    useCoachStore.getState().send('How much protein today?');
    assert.equal(useCoachStore.getState().messages.length, 0);
    assert.equal(useCoachStore.getState().busy, false);
    assert.equal(useAllowanceGateStore.getState().sheetOpen, true);
  });

  it('lets Coach send again once the refusal is cleared', () => {
    useCoachStore.setState({ messages: [], busy: false });
    useAllowanceGateStore.getState().reportExceeded({ ...DETAILS, resetsAt: new Date(Date.now() + 3_600_000).toISOString() });
    useAllowanceGateStore.getState().clear();
    assert.equal(isCoachBlockedLocally(useAllowanceGateStore.getState().block), false);
  });
});

describe('Daily coach limit', () => {
  it('reads resetsAt from AI_QUOTA_EXCEEDED details and falls back to the next 00:00 UTC', () => {
    const at = Date.parse('2026-11-30T10:00:00Z');
    const sent = dailyBlockFromDetails({ scope: 'feature', resetsAt: '2026-12-01T00:00:00.000Z' }, at);
    assert.equal(sent.scope, 'feature');
    assert.equal(sent.resetsAt, '2026-12-01T00:00:00.000Z');
    assert.equal(dailyBlockFromDetails(undefined, at).resetsAt, '2026-12-01T00:00:00.000Z');
    assert.equal(dailyBlockFromDetails({ resetsAt: '2026-11-29T00:00:00Z' }, at).resetsAt, '2026-12-01T00:00:00.000Z');
    assert.equal(isDailyLimitActive(sent, at), true);
    assert.equal(isDailyLimitActive(sent, Date.parse('2026-12-01T00:00:01Z')), false);
  });

  it('records a coach daily refusal and holds sends without opening the upgrade sheet', () => {
    useAllowanceGateStore.setState({ block: null, sheetOpen: false });
    useAllowanceGateStore.getState().reportDailyLimit({ scope: 'feature', resetsAt: new Date(Date.now() + 3_600_000).toISOString() });
    useCoachStore.setState({ messages: [], busy: false });
    useCoachStore.getState().send('Plan my legs day');
    assert.equal(useCoachStore.getState().messages.length, 0);
    assert.equal(useAllowanceGateStore.getState().sheetOpen, false);
    useAllowanceGateStore.getState().clearDaily();
    assert.equal(useAllowanceGateStore.getState().dailyBlock, null);
  });

  it('wires AI_QUOTA_EXCEEDED from the coach stream into the gate', () => {
    const store = readFileSync(join(__dirname, '../src/features/ai-coach/store/coachStore.ts'), 'utf8');
    assert.match(store, /sseErr\?\.code === 'AI_QUOTA_EXCEEDED'\) useAllowanceGateStore\.getState\(\)\.reportDailyLimit/);
  });
});

describe('Coach limit notice', () => {
  const now = Date.parse('2026-11-30T10:00:00Z');
  const weekly = (unitsUsed: number, extra: Partial<AllowanceWindow> = {}): AllowanceWindow => ({
    period: 'weekly',
    periodStart: '2026-11-30',
    resetsAt: '2026-12-07T00:00:00.000Z',
    unitLimit: 100,
    unitsUsed,
    unitsRemaining: Math.max(0, 100 - unitsUsed),
    warningThresholds: [80, 90, 100],
    ...extra,
  });
  const base = { blocked: false, period: null, resetsAt: null, dailyResetsAt: null, actionFor: () => 'upgrade' as const, now };

  it('shows nothing below 80%', () => {
    assert.equal(coachLimitNotice({ ...base, windows: [weekly(79)] }), null);
    assert.equal(coachLimitNotice({ ...base, windows: [] }), null);
  });

  it('warns at 80% (dismissible) and 90% (persistent) with an upgrade link', () => {
    const at80 = coachLimitNotice({ ...base, windows: [weekly(85)] })!;
    assert.equal(at80.tone, 'warning');
    assert.match(at80.text, /used 85% of your weekly limit · resets /);
    assert.equal(at80.action, 'upgrade');
    assert.ok(at80.dismissKey);
    const at90 = coachLimitNotice({ ...base, windows: [weekly(92)] })!;
    assert.equal(at90.dismissKey, null);
    assert.equal(coachLimitNotice({ ...base, actionFor: () => null, windows: [weekly(92)] })!.action, null);
    assert.equal(coachLimitNotice({ ...base, actionFor: () => 'renew', windows: [weekly(92)] })!.action, 'renew');
  });

  it('puts an exhausted allowance first, then the daily limit (no upgrade)', () => {
    const resetsAt = '2026-12-07T00:00:00.000Z';
    const blocked = coachLimitNotice({ ...base, blocked: true, period: 'weekly', resetsAt, dailyResetsAt: resetsAt, windows: [] })!;
    assert.equal(blocked.tone, 'error');
    assert.match(blocked.text, /^Weekly limit reached · resets /);
    assert.equal(blocked.action, 'upgrade');
    const daily = coachLimitNotice({ ...base, dailyResetsAt: '2026-12-01T00:00:00.000Z', windows: [weekly(85)] })!;
    assert.match(daily.text, /^Daily coach limit reached · resets /);
    assert.equal(daily.action, null);
    assert.equal(daily.dismissKey, null);
  });

  it('offers Renew when ended and Upgrade only when a higher plan lifts the limit', () => {
    const plan = (code: 'free' | 'plus' | 'pro', tierRank: number, weekly?: number | null): SubscriptionPlan => ({
      code,
      name: code,
      description: null,
      tierRank,
      isDefault: code === 'free',
      prices: [],
      ...(weekly === undefined ? {} : { allowances: [{ period: 'weekly' as const, unitLimit: weekly }] }),
    });
    const plans = [plan('free', 0, 50), plan('plus', 1, 200), plan('pro', 2, 200)];
    const args = { ended: false, plans, period: 'weekly' as const };
    assert.equal(limitAction({ ...args, ended: true, currentTierRank: 2, unitLimit: 200 }), 'renew');
    assert.equal(limitAction({ ...args, currentTierRank: 0, unitLimit: 50 }), 'upgrade');
    // Plus → Pro has the same weekly limit, so an upgrade would not help; the top plan has nothing to offer.
    assert.equal(limitAction({ ...args, currentTierRank: 1, unitLimit: 200 }), null);
    assert.equal(limitAction({ ...args, currentTierRank: 2, unitLimit: 200 }), null);
    // Unlimited or unknown allowances on a higher plan count as lifting it; with no window any higher plan does.
    assert.equal(limitAction({ ...args, plans: [plan('plus', 1, 200), plan('pro', 2, null)], currentTierRank: 1, unitLimit: 200 }), 'upgrade');
    assert.equal(limitAction({ ...args, plans: [plan('plus', 1), plan('pro', 2)], currentTierRank: 1, unitLimit: 200 }), 'upgrade');
    assert.equal(limitAction({ ...args, period: null, currentTierRank: 1, unitLimit: null }), 'upgrade');
  });

  it('formats reset times and freshness like a status line', () => {
    const local = new Date(now + 2 * 3_600_000);
    local.setMinutes(5);
    assert.match(formatResetWhen(local.toISOString(), now), /^\d{1,2}:05 (AM|PM)$/);
    assert.match(formatResetWhen(new Date(now + 3 * 86_400_000).toISOString(), now), /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{1,2}:\d{2} (AM|PM)$/);
    assert.match(formatResetWhen(new Date(now + 20 * 86_400_000).toISOString(), now), /^\d{1,2} [A-Z][a-z]{2}$/);
    assert.equal(formatUpdatedAgo(now - 10_000, now), 'just now');
    assert.equal(formatUpdatedAgo(now - 5 * 60_000, now), '5 min ago');
    assert.equal(formatUpdatedAgo(0, now), null);
  });
});

describe('Allowance gate wiring', () => {
  const read = (p: string) => readFileSync(join(__dirname, '../src', p), 'utf8');

  it('mounts the upgrade host app-wide and gates every Coach entry point', () => {
    assert.match(read('app/AppShell.tsx'), /<AllowanceUpgradeHost \/>/);
    const coach = read('features/ai-coach/screens/CoachScreen.tsx');
    assert.match(coach, /disabled=\{busy \|\| allowanceBlocked \|\| dailyBlocked\}/);
    assert.match(coach, /<CoachLimitNotice gate=\{allowance\} onUpgrade=\{openUpgrade\} onRenew=\{\(\) => navigate\('subscriptionExpired'\)\} \/>/);
    assert.match(coach, /onSend=\{ask\}/);
    assert.match(coach, /<CoachWelcome onAsk=\{ask\} \/>/);
    assert.match(coach, /onFollowUp=\{ask\}/);
    assert.match(read('features/ai-coach/store/coachStore.ts'), /sseErr\?\.code === 'AI_ALLOWANCE_EXCEEDED'/);
  });
});
