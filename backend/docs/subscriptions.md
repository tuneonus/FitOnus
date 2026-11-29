# Subscriptions and AI allowances

The `subscriptions` module (`src/modules/subscriptions/`) owns plans, member subscriptions, entitlements and the
weighted AI allowance. Migration `0037_create_subscriptions_and_ai_allowances.sql` creates its tables.

- **Entitlement** is always resolved on the server from `user_subscriptions` at read time. A subscription stops
  granting access at `expires_at` even before the expiry sweep (`ExpireElapsedSubscriptionsUseCase`) records it.
  Members without a live subscription get the default plan (`free`).
- **AI allowance**: each AI request costs its feature's weight in units (seeded: `coach_chat` 1, `voice_meal` 2,
  `meal_photo` 3, `workout_generator` 5). Weekly windows reset Monday 00:00 UTC and monthly windows reset on the 1st at
  00:00 UTC. The quota ledger is `user_ai_usage.allowance_units`. Semantic-cache hits cost 0 units. The per-feature
  daily limits (`AI_QUOTA_EXCEEDED`) still apply. An exhausted weekly or monthly window answers `AI_ALLOWANCE_EXCEEDED`.
- **No allowance limits are seeded.** A plan without an active policy for a period has no limit for that period.
- Administrators can change only `manual` (complimentary) subscriptions. Store subscriptions will belong to their
  provider adapter.

## Member API

Mounted at `/api/v1/subscriptions` (Monetization M06) and listed in `/api/v1/openapi.json` under the "Subscriptions"
tag. Every route needs a member session (`401` without one) and reads only the caller's own data: no route takes a
user id. Responses use the standard envelope `{ success, data, message }`. Times are ISO 8601 UTC; dates are
`YYYY-MM-DD` UTC days. Amounts are integer minor units (paise).

### `GET /plans`

Active plans in tier order (plus the caller's current plan if it has been retired), with active prices and the
allowance configured for each period. `unitLimit: null` means the plan has no limit for that period; only the daily
abuse limits apply. Limits come only from `ai_allowance_policies`; none are seeded.

```ts
{
  currentPlanCode: string;
  plans: {
    code: string; name: string; description: string | null; tierRank: number; isDefault: boolean;
    isCurrent: boolean;
    prices: { billingPeriod: 'monthly' | 'yearly'; currency: string; amountMinor: number }[];
    allowances: { period: 'weekly' | 'monthly'; unitLimit: number | null; warningThresholds: number[] }[]; // both periods
  }[];
}
```

### `GET /me`

The entitlement resolved at request time, so expiry applies at `expiresAt` even before the expiry sweep runs.

```ts
{
  asOf: string;                       // server time of the resolution
  plan: { code; name; description; tierRank; isDefault };
  source: 'subscription' | 'default';
  isComplimentary: boolean;           // current access comes from an administrator grant
  accessExpiresAt: string | null;     // null on the default plan
  daysRemaining: number | null;       // whole days until accessExpiresAt, rounded up
  subscription: null | {              // the live subscription, even when it grants no access
    id: string; planCode: string;
    status: 'active' | 'in_grace_period' | 'on_hold' | 'paused' | 'expired';
    accessState: 'active' | 'grace_period' | 'not_started' | 'on_hold' | 'paused' | 'elapsed';
    grantType: 'complimentary' | 'paid' | 'trial';
    provider: 'manual' | 'revenuecat' | 'razorpay';
    billingPeriod: 'monthly' | 'yearly' | 'custom';
    startsAt: string; expiresAt: string; autoRenew: boolean; cancelledAt: string | null;
  };
}
```

A subscription past `expiresAt` that the sweep has not recorded yet is returned with `status: 'expired'` and
`accessState: 'elapsed'`; it grants nothing, so `plan` is the default plan. Administrator notes and actor ids are not
returned.

### `GET /me/ai-allowance`

Resolved by the same allowance service the AI quota enforces (plan policy, overrides and bonuses).

```ts
{
  asOf: string;
  planCode: string;
  windows: {                          // always two entries: weekly, then monthly
    period: 'weekly' | 'monthly';
    periodStart: string; periodEnd: string;   // UTC days, [start, end)
    resetsAt: string;                 // periodEnd at 00:00 UTC
    unitLimit: number | null;         // null: no limit for this period (usage is still reported)
    unitsUsed: number;
    unitsRemaining: number | null;    // never negative
    percentUsed: number | null;       // 0-100, one decimal; 100 for a 0-unit override
    warningThresholds: number[];      // ascending; [] when unlimited
    thresholdsReached: number[];      // thresholds the current usage has reached
    exhausted: boolean;               // the next charged request would be refused (AI_ALLOWANCE_EXCEEDED)
  }[];
  featureWeights: { feature: 'coach_chat' | 'voice_meal' | 'meal_photo' | 'workout_generator'; units: number }[];
  byFeature: { feature: string; requests: number; unitsUsed: number }[]; // current monthly window
}
```

### `GET /me/billing-history?cursor=&limit=`

Newest first. `limit` is 1-50 (default 20). Pass the previous page's `nextCursor` as `cursor`; `nextCursor` is
`null` on the last page. A cursor that is not one of the caller's records answers `400 VALIDATION_FAILED`.
Complimentary grants, extensions and plan changes appear as ₹0 `complimentary` records.

```ts
{
  items: {
    id: string;
    recordType: 'payment' | 'refund' | 'complimentary' | 'adjustment';
    status: string;
    provider: 'manual' | 'revenuecat' | 'razorpay';
    planCode: string | null; planName: string | null;
    currency: string; amountMinor: number; taxMinor: number; refundedMinor: number;
    periodStart: string | null; periodEnd: string | null;
    description: string | null;
    occurredAt: string;
  }[];
  nextCursor: string | null;
}
```

The mobile client (`mobile/src/features/subscription/`) reads these paths. Its types are a subset of these
responses. `/me/access-requests` is not built yet and answers `404`, which the client shows as "not available".

## Administrator API

Mounted at `/api/v1/admin/subscriptions` and listed in `/api/v1/openapi.json` under the "Admin Subscriptions" tag.
Reads need `subscriptions:read`. Writes need `subscriptions:manage`. Only the `admin` role has these permissions.
Each write runs in a single transaction that also inserts its `admin_audit_logs` row. If the audit insert fails, the
change rolls back. Request bodies are strict: unknown fields fail with `400 VALIDATION_FAILED`.

| Method | Path                                                | Access | Body / query                                                                       |
| ------ | --------------------------------------------------- | ------ | ---------------------------------------------------------------------------------- |
| GET    | `/members/lookup`                                   | read   | `?email=` (exact, case-insensitive)                                                |
| GET    | `/members/:userId`                                  | read   | Returns `{ member, entitlement }`                                                  |
| GET    | `/members/:userId/history`                          | read   | Returns subscriptions, the latest 100 events and the latest 100 billing records    |
| GET    | `/members/:userId/ai-usage`                         | read   | `?from=&to=` (UTC dates, default: this month, at most 92 days)                     |
| POST   | `/members/:userId/grant`                            | manage | `{ planCode, validity, note? }`, returns 201; 409 while a live subscription exists |
| POST   | `/members/:userId/extend`                           | manage | `{ validity, reason? }` adds time to the current expiry                            |
| POST   | `/members/:userId/change-plan`                      | manage | `{ planCode, validity?, reason? }` supersedes the current subscription             |
| POST   | `/members/:userId/revoke`                           | manage | `{ reason }` (required)                                                            |
| GET    | `/members/:userId/adjustments`                      | read   | All bonus/override adjustments, newest first                                       |
| POST   | `/members/:userId/adjustments`                      | manage | `{ type, period, units, startsAt?, endsAt?, reason }`, returns 201                 |
| POST   | `/members/:userId/adjustments/:adjustmentId/revoke` | manage | `{ reason? }`                                                                      |
| GET    | `/plans`                                            | read   | Plans with active prices and active allowance policies                             |
| PUT    | `/plans/:planCode/allowances/:period`               | manage | `{ unitLimit, warningThresholds? }` (default `[80, 90, 100]`)                      |
| DELETE | `/plans/:planCode/allowances/:period`               | manage | Removes the limit for that period                                                  |
| GET    | `/feature-weights`                                  | read   | Current and historical weights                                                     |
| PUT    | `/feature-weights/:action`                          | manage | `{ units }` (0-1000), applies from the next request                                |

`validity` takes one of these forms: `{ kind: 'monthly' }`, `{ kind: 'yearly' }`, `{ kind: 'days', days }`, or
`{ kind: 'until', expiresAt }`. `period` is `weekly` or `monthly`. Each grant, extension and plan change writes a
₹0 `complimentary` billing record.

Adjustment rules:

- A `bonus` adds units to the plan's limit while it is in force. It needs at least 1 unit and an end date.
- An `override` replaces the plan's limit. The newest override in force wins. An override of 0 units blocks the
  allowance. An override may be open-ended.
- An end date must be in the future and after the start date. No date may be more than the maximum validity ahead.

Per-member AI usage combines two sources:

- Requests and allowance units come from the quota ledger (`user_ai_usage`).
- Provider requests, failed provider requests, tokens and estimated cost come from provider telemetry
  (`gemini_usage_events`).

The response does not reconcile these two sources. A cache hit is a ledger request with no provider request, and one
request can make several provider calls. `allowance.windows` shows the current UTC windows with `unitsUsed`,
`unitsRemaining`, `percentUsed` and `resetsAt`. `allowance.warnings` lists the thresholds already recorded for those
windows. Warning delivery to members is not implemented yet.

Audit actions (`AuditAction` in `modules/admin/domain/admin-audit-log.ts`):

- `subscription.grant`, `subscription.extend`, `subscription.change_plan` and `subscription.revoke`
- `subscription.allowance_policy_set` and `subscription.allowance_policy_remove`
- `subscription.feature_weight_set`
- `subscription.allowance_adjustment_create` and `subscription.allowance_adjustment_revoke`

Policy and weight changes keep the previous row as inactive history and serialise per key with a transaction-scoped
advisory lock.

## Tests

- Unit: `tests/unit/subscriptions/` covers domain rules, admin use-case validation, authorisation and audit
  ordering, and member expiry states, allowance arithmetic and cursor handling.
- Integration (needs PostgreSQL; see [development.md](development.md)):
  - `tests/integration/database/subscriptions-schema.test.ts`
  - `tests/integration/repositories/subscriptions.test.ts`
  - `tests/integration/repositories/ai-allowance.test.ts`
  - `tests/integration/http/subscriptions-admin.http.test.ts`, which covers every admin endpoint, its audit rows, and
    rollback when the audit insert fails
  - `tests/integration/http/subscriptions-member.http.test.ts`, which covers the member API, own-data isolation,
    expiry before the sweep and billing pagination

## Not built yet

- Member access requests (`/subscriptions/me/access-requests`)
- A scheduled expiry sweep
- Warning delivery
- Store/payment provider adapters (RevenueCat)
