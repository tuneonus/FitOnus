import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dashboardApi } from '../src/features/dashboard/api';
import {
  formatRelativeDay,
  formatTrendDate,
  formatVolumeKg,
  summarizeTrendPoints,
} from '../src/features/dashboard/utils/chart-metrics';

describe('Dashboard chart & formatting helpers', () => {
  it('formats YYYY-MM-DD trend dates in UTC without timezone day-shift', () => {
    const label = formatTrendDate('2026-11-06', { month: 'short', day: 'numeric' });
    assert.equal(label, 'Nov 6');
  });

  it('computes total, daily average, and peak day for a registration trend', () => {
    const summary = summarizeTrendPoints([
      { date: '2026-11-01', count: 2 },
      { date: '2026-11-02', count: 6 },
      { date: '2026-11-03', count: 4 },
    ]);

    assert.equal(summary.total, 12);
    assert.equal(summary.averagePerDay, 4);
    assert.deepEqual(summary.peak, { date: '2026-11-02', count: 6 });
  });

  it('returns null peak when trend is empty or all zero counts', () => {
    assert.deepEqual(summarizeTrendPoints([]), {
      total: 0,
      averagePerDay: 0,
      peak: null,
    });

    const zeroSummary = summarizeTrendPoints([
      { date: '2026-11-01', count: 0 },
      { date: '2026-11-02', count: 0 },
    ]);
    assert.equal(zeroSummary.total, 0);
    assert.equal(zeroSummary.averagePerDay, 0);
    assert.equal(zeroSummary.peak, null);
  });

  it('formats relative days accurately against a reference date', () => {
    const now = new Date('2026-12-03T12:00:00Z');
    assert.equal(formatRelativeDay('2026-12-03T08:00:00Z', now), 'Today');
    assert.equal(formatRelativeDay('2026-12-02T22:00:00Z', now), 'Yesterday');
    assert.equal(formatRelativeDay('2026-11-29T10:00:00Z', now), '4d ago');
    assert.equal(formatRelativeDay('2026-11-19T10:00:00Z', now), '2w ago');
    assert.equal(formatRelativeDay('2026-10-01T10:00:00Z', now), '2mo ago');
  });

  it('formats lifted volume in kg below 1000 and tons at/above 1000', () => {
    assert.equal(formatVolumeKg(850), '850 kg');
    assert.equal(formatVolumeKg(15400), '15.4 t');
  });
});

describe('Dashboard enhanced fetch with challenge stats', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('loads challengeStats alongside challenges when /challenges/stats succeeds', async () => {
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.includes('/dashboard/stats')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({
            success: true,
            data: {
              totalUsers: 10,
              activeUsers: 8,
              disabledUsers: 2,
              activeUsers7d: 5,
              activeUsers30d: 8,
              completedOnboarding: 7,
              pendingOnboarding: 3,
              newRegistrations7d: 2,
              newRegistrations30d: 6,
              recentUsers: [],
              registrationTrend: [],
            },
          }),
        } as unknown as Response;
      }
      if (url.includes('/challenges/stats')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({
            success: true,
            data: {
              totalChallenges: 4,
              publishedChallenges: 3,
              draftChallenges: 1,
              archivedChallenges: 0,
              totalEnrollments: 42,
              activeParticipants: 18,
              completedEnrollments: 12,
              completionRatePct: 28.6,
              totalBadgesAwarded: 15,
              totalPointsAwarded: 1200,
            },
          }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ success: true, data: [] }),
      } as unknown as Response;
    }) as typeof fetch;

    const data = await dashboardApi.getEnhancedDashboard('7d');
    assert.equal(data.challengeStats?.activeParticipants, 18);
    assert.equal(data.challengeStats?.publishedChallenges, 3);
    assert.equal(data.errors.challenges, undefined);
  });
});

