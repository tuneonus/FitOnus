import { describe, expect, it } from 'vitest';
import type { SqlExecutor } from '../../../src/database/transaction.js';
import { PgAppSettingsRepository } from '../../../src/modules/app-settings/index.js';
import type { UnitOfWork } from '../../../src/shared/application/unit-of-work.js';

const USER = '11111111-1111-4111-8111-111111111111';

interface Recorded {
  sql: string;
  values: readonly unknown[];
  insideUnitOfWork: boolean;
}

/** Records every statement and whether it ran inside `uow.run`, answering from a scripted queue. */
function harness(answers: Record<string, unknown>[][]) {
  const statements: Recorded[] = [];
  let depth = 0;
  const queue = [...answers];
  const db: SqlExecutor = {
    async query(sql: string, values: readonly unknown[] = []) {
      statements.push({ sql, values, insideUnitOfWork: depth > 0 });
      return { rows: queue.shift() ?? [], rowCount: 0 } as never;
    },
  };
  const uow: UnitOfWork = {
    async run<T>(work: () => Promise<T>): Promise<T> {
      depth += 1;
      try {
        return await work();
      } finally {
        depth -= 1;
      }
    },
  };
  return { repo: new PgAppSettingsRepository(db, uow), statements };
}

const counts = (action: number, total: number) => [
  { action_count: action, total_count: total, usage_date: '2026-11-12' },
];

describe('PgAppSettingsRepository.reserveAiUsage (SQL contract)', () => {
  it('takes the per-user advisory lock first, then reads counts, then increments, all inside one transaction', async () => {
    const { repo, statements } = harness([[{}], counts(2, 5), [{ request_count: 3 }]]);

    const result = await repo.reserveAiUsage({
      userId: USER,
      actionType: 'meal_photo',
      actionLimit: 10,
      totalLimit: 50,
    });

    expect(result).toEqual({
      allowed: true,
      usageDate: '2026-11-12',
      actionCount: 3,
      totalCount: 6,
      unitsCharged: 0,
      allowanceWindows: [],
    });
    expect(statements).toHaveLength(3);
    expect(statements.every((s) => s.insideUnitOfWork)).toBe(true);
    expect(statements[0]!.sql).toContain('pg_advisory_xact_lock');
    expect(statements[0]!.values).toEqual([`ai_usage:${USER}`]);
    expect(statements[1]!.sql).toContain('FROM user_ai_usage');
    expect(statements[2]!.sql).toContain('ON CONFLICT (user_id, usage_date, action_type)');
  });

  it('counts UTC days, never the session-time-zone CURRENT_DATE', async () => {
    const { repo, statements } = harness([[{}], counts(0, 0), [{ request_count: 1 }]]);

    await repo.reserveAiUsage({
      userId: USER,
      actionType: 'coach_chat',
      actionLimit: 5,
      totalLimit: 5,
      usageDate: '2026-11-30',
    });

    const sql = statements.map((s) => s.sql).join('\n');
    expect(sql).not.toContain('CURRENT_DATE');
    expect(sql).toContain("AT TIME ZONE 'UTC'");
    expect(statements[1]!.values).toEqual([USER, 'coach_chat', '2026-11-30']);
  });

  it('uses the real column name request_count (the table has no `count` column)', async () => {
    const { repo, statements } = harness([[{}], counts(0, 0), [{ request_count: 1 }]]);

    await repo.reserveAiUsage({ userId: USER, actionType: 'coach_chat', actionLimit: 5, totalLimit: 5 });

    const sql = statements.map((s) => s.sql).join('\n');
    expect(sql).toContain('request_count');
    expect(sql).not.toMatch(/\bcount\s*=/);
    expect(sql).not.toMatch(/user_ai_usage\.count\b/);
  });

  it.each([
    ['feature limit', counts(10, 12), 'action_limit'],
    ['total limit', counts(3, 50), 'total_limit'],
  ])('writes nothing when the %s is reached', async (_name, row, reason) => {
    const { repo, statements } = harness([[{}], row]);

    const result = await repo.reserveAiUsage({
      userId: USER,
      actionType: 'meal_photo',
      actionLimit: 10,
      totalLimit: 50,
    });

    expect(result).toMatchObject({ allowed: false, reason });
    expect(statements).toHaveLength(2);
    expect(statements.some((s) => /INSERT|UPDATE/i.test(s.sql))).toBe(false);
  });

  it('a limit of 0 can never admit a request', async () => {
    const { repo } = harness([[{}], counts(0, 0)]);

    await expect(
      repo.reserveAiUsage({ userId: USER, actionType: 'meal_photo', actionLimit: 0, totalLimit: 50 }),
    ).resolves.toMatchObject({ allowed: false, reason: 'action_limit' });
  });
});

describe('PgAppSettingsRepository.reserveAiUsage with a subscription allowance (SQL contract)', () => {
  const allowance = {
    units: 5,
    windows: [
      { period: 'weekly' as const, periodStart: '2026-11-23', periodEnd: '2026-11-30', unitLimit: 20 },
      { period: 'monthly' as const, periodStart: '2026-11-01', periodEnd: '2026-12-01', unitLimit: 50 },
    ],
  };
  const input = { userId: USER, actionType: 'workout_generator' as const, actionLimit: 10, totalLimit: 50, allowance };

  it('sums every window in one statement inside the same locked transaction, then charges request and units', async () => {
    const { repo, statements } = harness([
      [{}],
      counts(1, 2),
      [
        { ord: '1', units_used: 10 },
        { ord: '2', units_used: 40 },
      ],
      [{ request_count: 2 }],
    ]);

    const result = await repo.reserveAiUsage(input);

    expect(statements).toHaveLength(4);
    expect(statements.every((s) => s.insideUnitOfWork)).toBe(true);
    expect(statements[2]!.sql).toContain('SUM(u.allowance_units)');
    expect(statements[2]!.values).toEqual([USER, ['2026-11-23', '2026-11-01'], ['2026-11-30', '2026-12-01']]);
    expect(statements[3]!.sql).toContain('allowance_units = user_ai_usage.allowance_units + EXCLUDED.allowance_units');
    expect(statements[3]!.values).toEqual([USER, 'workout_generator', '2026-11-12', 5]);
    expect(result).toMatchObject({
      allowed: true,
      unitsCharged: 5,
      allowanceWindows: [
        { period: 'weekly', unitsUsed: 15, unitLimit: 20 },
        { period: 'monthly', unitsUsed: 45, unitLimit: 50 },
      ],
    });
  });

  it('refuses without writing when the request does not fit in a window', async () => {
    const { repo, statements } = harness([
      [{}],
      counts(1, 2),
      [
        { ord: '1', units_used: 10 },
        { ord: '2', units_used: 46 },
      ],
    ]);

    const result = await repo.reserveAiUsage(input);

    expect(result).toMatchObject({
      allowed: false,
      reason: 'allowance_limit',
      window: { period: 'monthly', unitsUsed: 46, unitLimit: 50 },
    });
    expect(statements.some((s) => /INSERT|UPDATE/i.test(s.sql))).toBe(false);
  });

  it('checks the daily limits first: a daily refusal never reads the allowance', async () => {
    const { repo, statements } = harness([[{}], counts(10, 12)]);

    await expect(repo.reserveAiUsage(input)).resolves.toMatchObject({ allowed: false, reason: 'action_limit' });
    expect(statements).toHaveLength(2);
  });
});

describe('PgAppSettingsRepository.releaseAiUsage', () => {
  it('decrements atomically in one statement, never below zero, for the reserved day', async () => {
    const { repo, statements } = harness([[]]);

    await repo.releaseAiUsage({ userId: USER, actionType: 'voice_meal', usageDate: '2026-11-12' });

    expect(statements).toHaveLength(1);
    expect(statements[0]!.sql).toContain('GREATEST(request_count - 1, 0)');
    expect(statements[0]!.sql).toContain('GREATEST(allowance_units - $4, 0)');
    expect(statements[0]!.values).toEqual([USER, '2026-11-12', 'voice_meal', 0]);
  });

  it('also returns the allowance units charged with the request', async () => {
    const { repo, statements } = harness([[]]);

    await repo.releaseAiUsage({ userId: USER, actionType: 'meal_photo', usageDate: '2026-11-12', units: 3 });

    expect(statements[0]!.values).toEqual([USER, '2026-11-12', 'meal_photo', 3]);
  });
});

describe('PgAppSettingsRepository.refundAllowanceUnits', () => {
  it('returns units only: the request stays charged for the daily limits', async () => {
    const { repo, statements } = harness([[]]);

    await repo.refundAllowanceUnits({ userId: USER, actionType: 'coach_chat', usageDate: '2026-11-12', units: 1 });

    expect(statements).toHaveLength(1);
    expect(statements[0]!.sql).toContain('GREATEST(allowance_units - $4, 0)');
    expect(statements[0]!.sql).not.toContain('request_count');
  });
});
