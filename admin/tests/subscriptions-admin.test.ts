import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
/* eslint-disable @typescript-eslint/no-explicit-any */
import { MONETIZATION_CAPABILITIES } from '../src/features/subscriptions/capabilities';
import { subscriptionsApi } from '../src/features/subscriptions/api';
import {
  buildValidity,
  endOfUtcDay,
  formatMoney,
  manageableSubscription,
  parseThresholds,
  parseWholeNumber,
} from '../src/features/subscriptions/utils/format';
import { ALLOWANCE_RULES, SUBSCRIPTIONS_TABS } from '../src/features/subscriptions/constants';
import {
  MIN_LOOKUP_LENGTH,
  normalizeLookupQuery,
  rankEmailMatches,
} from '../src/features/subscriptions/utils/member-lookup';

const ADMIN_ROOT = path.join(__dirname, '..');
const FEATURE_DIR = path.join(ADMIN_ROOT, 'src', 'features', 'subscriptions');
const read = (relative: string) => readFileSync(path.join(ADMIN_ROOT, relative), 'utf8');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(name) ? [full] : [];
  });
}

describe('admin subscriptions: backend availability', () => {
  const UNAVAILABLE = ['editPrices', 'subscriptionAnalytics'];

  it('enables the M04/M07-A-backed capabilities and keeps prices and analytics disabled with a reason', () => {
    for (const [name, status] of Object.entries(MONETIZATION_CAPABILITIES)) {
      assert.equal(status.available, !UNAVAILABLE.includes(name), name);
      assert.ok(status.reason.trim().length > 0, `${name} needs a reason`);
    }
  });

  it('calls the API only through api.ts', () => {
    const files = sourceFiles(FEATURE_DIR);
    assert.ok(files.length >= 10, 'feature sources found');
    for (const file of files) {
      if (file.endsWith(`${path.sep}api.ts`)) continue;
      const src = readFileSync(file, 'utf8');
      assert.doesNotMatch(src, /\bapiClient\b|\bfetch\(/, file);
      assert.doesNotMatch(src, /['"`]\/(?:admin\/)?(?:subscriptions|plans|billing|access-requests|allowances)\b/, file);
    }
  });

  it('imports no payment SDKs', () => {
    for (const file of sourceFiles(FEATURE_DIR)) {
      assert.doesNotMatch(
        readFileSync(file, 'utf8'),
        /(?:from\s+|require\(|import\()['"][^'"]*(?:revenuecat|razorpay|stripe|react-native-purchases)/i,
        file,
      );
    }
  });

  it('renders an unavailable or blocked action disabled, with its reason linked for screen readers', () => {
    const src = read('src/features/subscriptions/components/GatedActions.tsx');
    assert.match(src, /\.available && onAction !== undefined && !blockedReason/);
    assert.match(src, /disabled=\{!enabled\}/);
    assert.match(src, /aria-describedby=\{enabled \? undefined : reasonId\}/);
  });
});

describe('admin subscriptions: API client', () => {
  const USER = '11111111-1111-4111-8111-111111111111';
  const ADJ = '22222222-2222-4222-8222-222222222222';

  async function capture(call: () => Promise<unknown>) {
    const originalFetch = globalThis.fetch;
    const seen: Array<{ url: string; method: string; body: unknown; idempotencyKey: string | null }> = [];
    globalThis.fetch = async (url: any, init?: any) => {
      seen.push({
        url: String(url),
        method: init?.method,
        body: init?.body ? JSON.parse(init.body) : undefined,
        idempotencyKey: new Headers(init?.headers).get('Idempotency-Key'),
      });
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ success: true, data: { ok: true } }),
      } as any;
    };
    try {
      const data = await call();
      assert.deepEqual(data, { ok: true });
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.equal(seen.length, 1);
    return { ...seen[0], path: seen[0].url.replace(/^.*\/api\/v1\/admin/, '') };
  }

  it('maps all 19 admin subscription routes', async () => {
    const m = `/subscriptions/members/${USER}`;
    const cases: Array<[() => Promise<unknown>, string, string, unknown?]> = [
      [() => subscriptionsApi.lookupMember(' a@b.co '), 'GET', '/subscriptions/members/lookup?email=a%40b.co'],
      [() => subscriptionsApi.getMember(USER), 'GET', m],
      [() => subscriptionsApi.getHistory(USER), 'GET', `${m}/history`],
      [() => subscriptionsApi.getMemberUsage(USER), 'GET', `${m}/ai-usage`],
      [
        () => subscriptionsApi.getMemberUsage(USER, { from: '2026-11-01', to: '' }),
        'GET',
        `${m}/ai-usage?from=2026-11-01`,
      ],
      [
        () => subscriptionsApi.grant(USER, { planCode: 'plus', validity: { kind: 'monthly' }, note: '' }),
        'POST',
        `${m}/grant`,
        { planCode: 'plus', validity: { kind: 'monthly' } },
      ],
      [
        () => subscriptionsApi.extend(USER, { validity: { kind: 'days', days: 7 }, reason: 'promo' }),
        'POST',
        `${m}/extend`,
        { validity: { kind: 'days', days: 7 }, reason: 'promo' },
      ],
      [() => subscriptionsApi.changePlan(USER, { planCode: 'pro' }), 'POST', `${m}/change-plan`, { planCode: 'pro' }],
      [() => subscriptionsApi.revoke(USER, ' abuse '), 'POST', `${m}/revoke`, { reason: 'abuse' }],
      [() => subscriptionsApi.listAdjustments(USER), 'GET', `${m}/adjustments`],
      [
        () => subscriptionsApi.createAdjustment(USER, { type: 'override', period: 'weekly', units: 0, endsAt: null, reason: 'x' }),
        'POST',
        `${m}/adjustments`,
        { type: 'override', period: 'weekly', units: 0, endsAt: null, reason: 'x' },
      ],
      [() => subscriptionsApi.revokeAdjustment(USER, ADJ), 'POST', `${m}/adjustments/${ADJ}/revoke`, {}],
      [() => subscriptionsApi.getPlans(), 'GET', '/subscriptions/plans'],
      [
        () => subscriptionsApi.setAllowancePolicy('free', 'daily', { unitLimit: 5, warningThresholds: [60, 85, 100], isEnforced: false }),
        'PUT',
        '/subscriptions/plans/free/allowances/daily',
        { unitLimit: 5, warningThresholds: [60, 85, 100], isEnforced: false },
      ],
      [
        () => subscriptionsApi.setAllowancePolicy('plus', 'monthly', { unitLimit: 500, warningThresholds: [80, 100] }),
        'PUT',
        '/subscriptions/plans/plus/allowances/monthly',
        { unitLimit: 500, warningThresholds: [80, 100] },
      ],
      [() => subscriptionsApi.removeAllowancePolicy('plus', 'weekly'), 'DELETE', '/subscriptions/plans/plus/allowances/weekly'],
      [() => subscriptionsApi.getFeatureWeights(), 'GET', '/subscriptions/feature-weights'],
      [() => subscriptionsApi.setFeatureWeight('meal_photo', 4), 'PUT', '/subscriptions/feature-weights/meal_photo', { units: 4 }],
      [() => subscriptionsApi.listAccessRequests(), 'GET', '/subscriptions/access-requests'],
      [
        () => subscriptionsApi.listAccessRequests({ status: 'all', cursor: ADJ, limit: 20 }),
        'GET',
        `/subscriptions/access-requests?status=all&cursor=${ADJ}&limit=20`,
      ],
      [
        () => subscriptionsApi.approveAccessRequest(ADJ, { validity: { kind: 'yearly' }, note: ' ' }),
        'POST',
        `/subscriptions/access-requests/${ADJ}/approve`,
        { validity: { kind: 'yearly' } },
      ],
      [
        () => subscriptionsApi.rejectAccessRequest(ADJ, ' Not eligible yet '),
        'POST',
        `/subscriptions/access-requests/${ADJ}/reject`,
        { reason: 'Not eligible yet' },
      ],
    ];
    for (const [call, method, expectedPath, body] of cases) {
      const req = await capture(call);
      assert.equal(req.method, method, expectedPath);
      assert.equal(req.path, expectedPath);
      assert.deepEqual(req.body, body, expectedPath);
    }
  });

  it('sends the Idempotency-Key header on access-request decisions only when given', async () => {
    const approve = await capture(() =>
      subscriptionsApi.approveAccessRequest(ADJ, { validity: { kind: 'monthly' } }, 'key-123456'),
    );
    assert.equal(approve.idempotencyKey, 'key-123456');
    const reject = await capture(() => subscriptionsApi.rejectAccessRequest(ADJ, 'no', 'key-abcdefg'));
    assert.equal(reject.idempotencyKey, 'key-abcdefg');
    const plain = await capture(() => subscriptionsApi.rejectAccessRequest(ADJ, 'no'));
    assert.equal(plain.idempotencyKey, null);
  });
});

describe('admin subscriptions: access-request review', () => {
  const src = read('src/features/subscriptions/components/AccessRequestsTab.tsx');

  it('approves with a validity and declines only with a reason, reusing one key per opened decision', () => {
    assert.match(src, /approveAccessRequest\(request\.id, \{ validity: builtValidity, note \}, idempotencyKey\)/);
    assert.match(src, /rejectAccessRequest\(request\.id, note, idempotencyKey\)/);
    assert.match(src, /if \(!note\.trim\(\)\) return setFormError/);
    assert.match(src, /<ValidityFields/);
  });

  it('filters by status, pages with the cursor and offers actions only on pending requests', () => {
    assert.match(src, /status: filter, cursor: nextCursor/);
    assert.match(src, /request\.status === 'pending' \?/);
  });
});

describe('admin subscriptions: form helpers', () => {
  it('builds validity and rejects bad input', () => {
    assert.deepEqual(buildValidity({ kind: 'yearly', days: '', until: '' }), { kind: 'yearly' });
    assert.deepEqual(buildValidity({ kind: 'days', days: '45', until: '' }), { kind: 'days', days: 45 });
    assert.equal(typeof buildValidity({ kind: 'days', days: '0', until: '' }), 'string');
    assert.equal(typeof buildValidity({ kind: 'days', days: '1.5', until: '' }), 'string');
    assert.equal(typeof buildValidity({ kind: 'until', days: '', until: '2000-01-01' }), 'string');
    assert.deepEqual(buildValidity({ kind: 'until', days: '', until: '2099-03-04' }), {
      kind: 'until',
      expiresAt: '2099-03-04T23:59:59.999Z',
    });
    assert.equal(endOfUtcDay('nope'), null);
  });

  it('parses thresholds and whole numbers within bounds', () => {
    assert.deepEqual(parseThresholds('90, 80,80, 100'), [80, 90, 100]);
    assert.equal(typeof parseThresholds(''), 'string');
    assert.equal(typeof parseThresholds('0, 50'), 'string');
    assert.equal(parseWholeNumber('12', 0, 100), 12);
    assert.equal(parseWholeNumber('-1', 0, 100), null);
    assert.equal(parseWholeNumber('101', 0, 100), null);
  });

  it('formats paise as rupees', () => {
    assert.match(formatMoney(9900), /^₹\s?99$/);
    assert.match(formatMoney(9950), /^₹\s?99\.50$/);
  });

  it('lets admins manage only live manual subscriptions', () => {
    const base = { member: {} as any, entitlement: { plan: {} as any, accessExpiresAt: null } };
    const sub = (provider: string) => ({ id: 's', provider }) as any;
    assert.equal(manageableSubscription({ ...base, entitlement: { ...base.entitlement, source: 'default', subscription: null } } as any), null);
    assert.equal(
      manageableSubscription({ ...base, entitlement: { ...base.entitlement, source: 'subscription', subscription: sub('revenuecat') } } as any),
      null,
    );
    assert.equal(
      manageableSubscription({ ...base, entitlement: { ...base.entitlement, source: 'subscription', subscription: sub('manual') } } as any)?.id,
      's',
    );
  });
});

describe('admin subscriptions: member lookup by email', () => {
  const users = [
    { id: '1', email: 'ravi.kumar@example.com', displayName: 'Ravi Kumar' },
    { id: '2', email: 'ops@fitonus.test', displayName: 'Ravi (name match only)' },
    { id: '3', email: 'ravi@example.com', displayName: 'R' },
    { id: '4', email: 'team.ravi@example.com', displayName: 'Team' },
  ];

  it('normalizes the query and needs at least three characters', () => {
    assert.equal(normalizeLookupQuery('  Ravi@Example.COM '), 'ravi@example.com');
    assert.equal(MIN_LOOKUP_LENGTH, 3);
  });

  it('puts the exact email first, then prefix matches, then other email matches', () => {
    // 'team.ravi@example.com' contains the full address too, so it follows the exact match.
    assert.deepEqual(
      rankEmailMatches(users, 'RAVI@example.com').map((u) => u.id),
      ['3', '4'],
    );
    assert.deepEqual(
      rankEmailMatches(users, 'ravi').map((u) => u.id),
      ['1', '3', '4'],
    );
  });

  it('drops rows that matched only on the display name, and returns nothing for an empty query', () => {
    assert.ok(!rankEmailMatches(users, 'ravi').some((u) => u.id === '2'));
    assert.deepEqual(rankEmailMatches(users, '   '), []);
  });
});

describe('admin subscriptions: approved allowance rules', () => {
  it('states configured enforcement, UTC resets, database warnings, cache and abuse limits', () => {
    const text = ALLOWANCE_RULES.map((rule) => `${rule.label}: ${rule.detail}`).join('\n');
    assert.match(text, /Weighted AI units/);
    assert.match(text, /Daily, weekly and monthly enforcement are configured per plan/);
    assert.match(text, /Every Monday at 00:00 UTC/);
    assert.match(text, /1st of every month at 00:00 UTC\. Yearly plans also reset monthly/);
    assert.match(text, /Thresholds come from each database policy/);
    assert.match(text, /semantic cache use 0 units/);
    assert.match(text, /daily request limits stay in force/);
  });
});

describe('admin subscriptions: wiring and reuse', () => {
  it('serves /subscriptions and lists it in the sidebar', () => {
    assert.match(read('app/subscriptions/page.tsx'), /<SubscriptionsView \/>/);
    assert.match(read('src/components/layout/Sidebar.tsx'), /\{ name: 'Subscriptions', href: '\/subscriptions', icon: Crown \}/);
  });

  it('offers the six monetization sections', () => {
    assert.deepEqual(
      SUBSCRIPTIONS_TABS.map((tab) => tab.id),
      ['members', 'plans', 'allowances', 'requests', 'analytics', 'history'],
    );
  });

  it('reuses the users API, profile modal, AI usage analytics, audit log and member history', () => {
    assert.match(read('src/features/subscriptions/hooks/useMemberLookup.ts'), /usersApi\.listUsers\(/);
    assert.match(read('src/features/subscriptions/components/MemberPanel.tsx'), /<UserDetailModal/);
    assert.match(read('src/features/subscriptions/components/AnalyticsTab.tsx'), /<GeminiAnalyticsSection/);
    assert.match(read('src/features/subscriptions/components/HistoryTab.tsx'), /href="\/audit-logs"/);
    assert.match(read('src/features/subscriptions/components/HistoryTab.tsx'), /<MemberHistory/);
    assert.match(read('src/features/subscriptions/components/MemberPanel.tsx'), /<MemberHistory/);
  });
});
