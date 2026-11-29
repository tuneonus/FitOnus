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
  isCoachBlockedLocally,
  useAllowanceGateStore,
} from '../src/features/subscription/stores/allowance-gate-store';
import type { AiUsage, AllowanceWindow } from '../src/features/subscription/types/subscription';
import { apiClient } from '../src/services/api-client';
import { useCoachStore } from '../src/features/ai-coach/store/coachStore';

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

  it('blocks when the remaining units cannot cover one coach request, never for a free request', () => {
    const low = [win({ unitsUsed: 99, unitsRemaining: 1, exhausted: false })];
    assert.equal(coachGate({ block: null, usage: usage(low, 2), usageFetchedAt: NOW, now: NOW }).blocked, true);
    assert.equal(coachGate({ block: null, usage: usage(low, 1), usageFetchedAt: NOW, now: NOW }).blocked, false);
    const zero = [win({ unitLimit: 0, unitsUsed: 0, unitsRemaining: 0, exhausted: true })];
    assert.equal(coachGate({ block: null, usage: usage(zero, 0), usageFetchedAt: NOW, now: NOW }).blocked, false);
  });
});

describe('Allowance refusal handling', () => {
  beforeEach(() => {
    useAllowanceGateStore.setState({ block: null, sheetOpen: false });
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

describe('Allowance gate wiring', () => {
  const read = (p: string) => readFileSync(join(__dirname, '../src', p), 'utf8');

  it('mounts the upgrade host app-wide and gates every Coach entry point', () => {
    assert.match(read('app/AppShell.tsx'), /<AllowanceUpgradeHost \/>/);
    const coach = read('features/ai-coach/screens/CoachScreen.tsx');
    assert.match(coach, /disabled=\{busy \|\| allowanceBlocked\}/);
    assert.match(coach, /onSend=\{ask\}/);
    assert.match(coach, /<CoachWelcome onAsk=\{ask\} \/>/);
    assert.match(coach, /onFollowUp=\{ask\}/);
    assert.match(read('features/ai-coach/store/coachStore.ts'), /sseErr\?\.code === 'AI_ALLOWANCE_EXCEEDED'/);
  });
});
