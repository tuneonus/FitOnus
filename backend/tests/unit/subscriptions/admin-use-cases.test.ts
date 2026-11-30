import { describe, expect, it } from 'vitest';
import type { UnitOfWork } from '../../../src/shared/application/unit-of-work.js';
import type {
  AllowanceAdjustmentRecord,
  AllowancePolicyRecord,
  SubscriptionAdminRepository,
} from '../../../src/modules/subscriptions/application/admin-ports.js';
import type {
  SubscriptionAuditPort,
  SubscriptionRepository,
} from '../../../src/modules/subscriptions/application/ports.js';
import {
  CreateAllowanceAdjustmentUseCase,
  GetMemberAiUsageUseCase,
  MAX_USAGE_RANGE_DAYS,
  normaliseThresholds,
  SetAllowancePolicyUseCase,
  SetFeatureWeightUseCase,
  type AdminSubscriptionDeps,
} from '../../../src/modules/subscriptions/application/use-cases/admin-subscriptions.js';
import { actorFor } from '../../helpers/fakes.js';

/** Validation, authorisation and audit ordering of the M04 administrator use cases (no database). */

const NOW = new Date('2026-11-29T10:00:00.000Z');
const MEMBER_ID = '11111111-1111-4111-8111-111111111111';
const admin = actorFor('admin');
const member = actorFor('member');

function setup() {
  const log: string[] = [];
  const policy = (unitLimit: number): AllowancePolicyRecord => ({
    id: `p-${unitLimit}`,
    planCode: 'plus',
    period: 'monthly',
    unitLimit,
    warningThresholds: [80, 90, 100],
    isEnforced: true,
    isActive: true,
    createdBy: admin.userId,
    updatedBy: admin.userId,
    createdAt: NOW,
    updatedAt: NOW,
  });
  const adminRepo = {
    findMember: async (id: string) =>
      id === MEMBER_ID
        ? { id, email: 'm@example.test', displayName: 'M', role: 'member', status: 'active', createdAt: NOW }
        : null,
    lockConfiguration: async (key: string) => void log.push(`lock:${key}`),
    deactivatePolicy: async () => (log.push('deactivate'), policy(100)),
    insertPolicy: async (input: { unitLimit: number }) => (log.push('insert'), policy(input.unitLimit)),
    deactivateWeight: async () => (log.push('deactivate'), null),
    insertWeight: async (action: string, units: number) => (
      log.push('insert'),
      { id: 'w', action, units, isActive: true, deactivatedAt: null, createdBy: admin.userId, createdAt: NOW }
    ),
    insertAdjustment: async (input: Omit<AllowanceAdjustmentRecord, 'id'>) => (
      log.push('insert'),
      { ...input, id: 'a', revokedAt: null, revokedBy: null, createdAt: NOW, createdBy: admin.userId }
    ),
  } as unknown as SubscriptionAdminRepository;
  const repo = {
    listPlans: async () => [{ code: 'plus' }, { code: 'pro' }, { code: 'free' }],
  } as unknown as SubscriptionRepository;
  const uow: UnitOfWork = {
    run: async <T>(work: () => Promise<T>) => {
      log.push('begin');
      const result = await work();
      log.push('commit');
      return result;
    },
  } as UnitOfWork;
  const audit: SubscriptionAuditPort = {
    recordAuditLog: async (entry) => void log.push(`audit:${entry.action}`),
  };
  const deps: AdminSubscriptionDeps = {
    repo,
    admin: adminRepo,
    uow,
    audit,
    clock: () => NOW,
    entitlements: {} as AdminSubscriptionDeps['entitlements'],
    allowance: {} as AdminSubscriptionDeps['allowance'],
  };
  return { deps, log };
}

describe('normaliseThresholds', () => {
  it('deduplicates and sorts whole percentages', () => {
    expect(normaliseThresholds([100, 80, 90, 80])).toEqual([80, 90, 100]);
  });

  it.each([[[]], [[0]], [[101]], [[50.5]], [Array.from({ length: 11 }, (_, i) => i + 1)]])(
    'rejects %j',
    (input) => {
      expect(() => normaliseThresholds(input)).toThrow(
        expect.objectContaining({ code: 'VALIDATION_FAILED' }),
      );
    },
  );
});

describe('SetAllowancePolicyUseCase', () => {
  it('locks, replaces and audits inside one transaction', async () => {
    const { deps, log } = setup();
    const result = await new SetAllowancePolicyUseCase(deps).execute(admin, {
      planCode: 'plus',
      period: 'monthly',
      unitLimit: 300,
    });
    expect(result.unitLimit).toBe(300);
    expect(log).toEqual([
      'begin',
      'lock:policy:plus:monthly',
      'deactivate',
      'insert',
      'audit:subscription.allowance_policy_set',
      'commit',
    ]);
  });

  it('refuses members, negative limits and unknown plans before touching storage', async () => {
    const { deps, log } = setup();
    const useCase = new SetAllowancePolicyUseCase(deps);
    await expect(
      useCase.execute(member, { planCode: 'plus', period: 'weekly', unitLimit: 1 }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      useCase.execute(admin, { planCode: 'plus', period: 'weekly', unitLimit: -1 }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    await expect(
      useCase.execute(admin, { planCode: 'gold', period: 'weekly', unitLimit: 1 }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(log).toEqual([]);
  });
});

describe('SetFeatureWeightUseCase', () => {
  it('accepts 0-1000 whole units and audits the change', async () => {
    const { deps, log } = setup();
    const useCase = new SetFeatureWeightUseCase(deps);
    await expect(useCase.execute(admin, { action: 'meal_photo', units: 1001 })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    await expect(useCase.execute(admin, { action: 'meal_photo', units: 0 })).resolves.toMatchObject({
      units: 0,
    });
    expect(log).toContain('audit:subscription.feature_weight_set');
  });
});

describe('CreateAllowanceAdjustmentUseCase', () => {
  const base = { userId: MEMBER_ID, period: 'monthly' as const, reason: 'Beta tester' };
  const later = new Date(NOW.getTime() + 86_400_000);

  it.each([
    ['a zero bonus', { adjustmentType: 'bonus' as const, units: 0, endsAt: later }, 'units'],
    ['an open-ended bonus', { adjustmentType: 'bonus' as const, units: 5 }, 'endsAt'],
    [
      'an end in the past',
      { adjustmentType: 'override' as const, units: 5, endsAt: new Date('2026-01-01') },
      'endsAt',
    ],
    [
      'an end before the start',
      {
        adjustmentType: 'override' as const,
        units: 5,
        startsAt: new Date('2027-02-01'),
        endsAt: new Date('2027-01-01'),
      },
      'endsAt',
    ],
    [
      'a date beyond the horizon',
      { adjustmentType: 'override' as const, units: 5, endsAt: new Date('2099-01-01') },
      'endsAt',
    ],
  ])('rejects %s', async (_label, input, field) => {
    const { deps, log } = setup();
    await expect(
      new CreateAllowanceAdjustmentUseCase(deps).execute(admin, { ...base, ...input }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { field },
    });
    expect(log).toEqual([]);
  });

  it('allows an open-ended override of zero units (blocks the allowance) and audits it', async () => {
    const { deps, log } = setup();
    const result = await new CreateAllowanceAdjustmentUseCase(deps).execute(admin, {
      ...base,
      adjustmentType: 'override',
      units: 0,
    });
    expect(result).toMatchObject({ unitAmount: 0, endsAt: null, startsAt: NOW });
    expect(log).toEqual(['begin', 'insert', 'audit:subscription.allowance_adjustment_create', 'commit']);
  });

  it('answers 404 for an unknown member', async () => {
    const { deps } = setup();
    await expect(
      new CreateAllowanceAdjustmentUseCase(deps).execute(admin, {
        ...base,
        userId: '22222222-2222-4222-8222-222222222222',
        adjustmentType: 'override',
        units: 1,
      }),
    ).rejects.toMatchObject({ code: 'USER_NOT_FOUND' });
  });
});

describe('GetMemberAiUsageUseCase range', () => {
  it('rejects inverted ranges and ranges longer than the maximum', async () => {
    const { deps } = setup();
    const useCase = new GetMemberAiUsageUseCase(deps);
    await expect(
      useCase.execute(admin, MEMBER_ID, { from: '2026-11-10', to: '2026-11-01' }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    const from = new Date(Date.UTC(2026, 0, 1));
    const to = new Date(from.getTime() + MAX_USAGE_RANGE_DAYS * 86_400_000).toISOString().slice(0, 10);
    await expect(useCase.execute(admin, MEMBER_ID, { from: '2026-01-01', to })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });

  it('needs subscriptions:read', async () => {
    const { deps } = setup();
    await expect(new GetMemberAiUsageUseCase(deps).execute(member, MEMBER_ID)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });
});
