# Subscriptions and AI allowances

The `subscriptions` module (`src/modules/subscriptions/`) owns plans, member subscriptions, entitlements and the
weighted AI allowance. Migration `0037_create_subscriptions_and_ai_allowances.sql` creates its tables;
`0038_create_subscription_access_requests_and_lifecycle_notices.sql` adds access requests and lifecycle notices.
`0040_add_revenuecat_subscription_sync.sql` lets complimentary and store subscriptions overlap and adds the
RevenueCat webhook ledger ([revenuecat-webhook.md](revenuecat-webhook.md)).

## DEV internal-testing allowance preparation

Migration `0045_add_daily_ai_allowance_policies.sql` adds daily windows and a separate `is_enforced` switch to each
policy. It changes no plan values, prices, subscriptions, feature weights, or consumption counters. It is prepared
only: applying it or changing existing DEV configuration requires separate approval. Do not apply it to production
as part of this work. Check migration numbering again against other sessions before any approved application.

The pending DEV data is [dev-ai-allowances.json](../scripts/fixtures/dev-ai-allowances.json). It is test/setup data,
never an application fallback. After separate approval, configure the DEV Admin Panel → Subscriptions → AI allowances:

| Plan | Daily | Weekly | Daily/weekly enforcement | Monthly enforcement |
| --- | ---: | ---: | --- | --- |
| Free | 5 | 20 | On | Off |
| Plus | 15 | 50 | On | Off |
| Pro | 30 | 100 | On | Off |

Keep the existing monthly value when switching monthly enforcement off. If a monthly policy does not exist,
create it with enforcement off; its stored limit does not affect admission while off. Keep the configured warning
thresholds at 80, 90 and 100 percent, and feature weights at Chat 1, Voice Meal 2, Food Photo 3, Workout Generation 5.
Future changes to these values and switches use the same audited Admin Panel/API; no rebuild is required.

All windows use UTC: daily resets at 00:00 UTC, weekly on Monday at 00:00 UTC, monthly on the first at 00:00 UTC.
Mobile renders reset timestamps in the device timezone with an offset. It displays daily/weekly percentages and,
on Choose Your Plan, each paid plan's multiplier against the tier below it (Plus against Free, Pro against Plus),
calculated from live enforced plan policies. A missing, disabled or zero baseline produces no invented multiplier. The plan catalogue and usage refresh on mount/focus and every minute.

Disabling enforcement retains the policy, threshold configuration and consumption history, and disables member
overrides for that period. Re-enabling checks all consumption already recorded in the current window. Removing a
policy is different: a standalone member override can still supply that period's limit.

Monthly admin analytics still aggregate the ledger for the selected date range (this month by default), independently
of the enforcement switches. The member API also retains monthly consumption for compatible clients. FitOnus weighted
consumption is never calculated from provider requests, tokens, retries or cost. Existing daily request-abuse caps
in Settings → AI remain separate; for example, a per-feature request cap may be reached before a plan's weighted
allowance. Review those DEV settings separately if that restricts the intended test scenario.

Missing/corrupt active feature weights fail closed for AI with `AI_UNAVAILABLE`; non-AI routes remain accessible.
Undispatched failures refund requests and allowance consumption. Dispatched failures stay charged once; retries
inside one admitted request do not add FitOnus charges. Cache hits refund allowance consumption but retain the
request count. An exhausted enforced window blocks even a zero-weight AI action; insufficient remaining allowance
blocks only actions that do not fit. Upgrades and expiration resolve the new plan against existing calendar usage.

Deploying code that reads `is_enforced` requires migration 0045 first. Older mobile builds may not understand daily
periods; validate the matching DEV build before internal testing. No migration, preset or remote setting is applied
by the test or build commands, except migrations inside explicitly authorized disposable local test fixtures.

- **Entitlement** is always resolved on the server from `user_subscriptions` at read time. A subscription stops
  granting access at `expires_at` even before the expiry sweep (`ExpireElapsedSubscriptionsUseCase`) records it.
  Members without a live subscription get the default plan (`free`). A member may hold one live complimentary
  subscription and store subscriptions at the same time; the best plan among those that grant access wins (higher
  tier, then the store subscription, then the later expiry). See
  [revenuecat-webhook.md](revenuecat-webhook.md#overlap-with-complimentary-grants).
- **AI allowance**: each AI request costs its active database feature weight. The quota ledger is
  `user_ai_usage.allowance_units`, tracked even with enforcement off. Semantic-cache hits cost 0 units. Separate
  request-abuse limits (`AI_QUOTA_EXCEEDED`) still apply. An exhausted or insufficient enforced daily, weekly or
  monthly window answers `AI_ALLOWANCE_EXCEEDED`.
- **No allowance limits are seeded.** A plan without an active policy for a period has no limit for that period.
- Administrators can change only `manual` (complimentary) subscriptions. Store subscriptions change only through
  their provider (the RevenueCat webhook). Grant, extend, change plan and revoke act on the member's complimentary
  subscription, and a grant may sit next to a store subscription.

## Member API

Mounted at `/api/v1/subscriptions` (Monetization M06) and listed in `/api/v1/openapi.json` under the "Subscriptions"
tag. Every route needs a member session (`401` without one) and reads only the caller's own data: no route takes a
user id. Responses use the standard envelope `{ success, data, message }`. Times are ISO 8601 UTC; dates are
`YYYY-MM-DD` UTC days. Amounts are integer minor units (paise).

### `GET /plans`

Active plans in tier order (plus the caller's current plan if it has been retired), with active prices and the
allowance configured for each period. `unitLimit: null` means enforcement is off or no policy exists for that period; the daily
abuse limits apply. Limits come only from `ai_allowance_policies`; none are seeded.

```ts
{
  currentPlanCode: string;
  plans: {
    code: string; name: string; description: string | null; tierRank: number; isDefault: boolean;
    isCurrent: boolean;
    prices: { billingPeriod: 'monthly' | 'yearly'; currency: string; amountMinor: number }[];
    allowances: { period: 'daily' | 'weekly' | 'monthly'; unitLimit: number | null; warningThresholds: number[] }[];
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
  windows: {                          // daily, weekly, monthly; consumption retained for every period
    period: 'daily' | 'weekly' | 'monthly';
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
responses.

### Access requests (M07-A)

A member asks an administrator for a higher plan. At most one request is `pending` per member: a partial unique index
(`subscription_access_requests_one_pending_idx`) enforces it, and the check runs under the member's subscription
lock, so concurrent submissions cannot both succeed. `POST` accepts an `Idempotency-Key` header (8-255 characters of
`A-Za-z0-9_-.:`): a retry with the same key and body replays the first response with `Idempotent-Replayed: true`;
the same key with a different body answers `422 IDEMPOTENCY_KEY_REUSED`.

```ts
// AccessRequest (member view)
{
  id: string;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  requestedPlan: { code: string; name: string };
  currentPlanCode: string;            // the plan the member had when asking
  message: string | null;
  rejectionReason: string | null;     // the administrator's reason, only when rejected
  createdAt: string;
  decidedAt: string | null;           // approval, rejection or cancellation time
}
```

| Method | Path                                         | Body                                     | Success                    |
| ------ | -------------------------------------------- | ---------------------------------------- | -------------------------- |
| GET    | `/me/access-requests`                        | none                                     | 200 `{ items: AccessRequest[] }`, latest 50, newest first |
| POST   | `/me/access-requests`                        | `{ planCode, message? }` (message ≤ 500) | 201 `AccessRequest`        |
| POST   | `/me/access-requests/:requestId/cancel`      | none                                     | 200 `AccessRequest`        |

Errors for `POST /me/access-requests`:

- `400 VALIDATION_FAILED` for a malformed body or an unknown field.
- `422 INVALID_STATE_TRANSITION` with `reason: 'plan_not_requestable'` when the plan is unknown, retired or the
  default plan.
- `409 CONFLICT` with `reason: 'not_an_upgrade'` when the plan is not above the caller's current plan.
- `409 CONFLICT` with `reason: 'request_pending'` (and `requestId` when known) while a request is pending.
- `409 INVALID_STATE_TRANSITION` with `reason: 'provider_managed'` when a store subscription grants the current plan.

Cancelling answers `404` for a missing or another member's request, and `409 INVALID_STATE_TRANSITION`
(`reason: 'not_pending'`) once it is decided.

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
| PUT    | `/plans/:planCode/allowances/:period`               | manage | `{ unitLimit, warningThresholds?, isEnforced? }`; omitted fields preserve the previous policy, or use database defaults for a new one |
| DELETE | `/plans/:planCode/allowances/:period`               | manage | Removes the limit for that period                                                  |
| GET    | `/feature-weights`                                  | read   | Current and historical weights                                                     |
| PUT    | `/feature-weights/:action`                          | manage | `{ units }` (0-1000), applies from the next request                                |
| GET    | `/access-requests`                                  | read   | `?status=pending\|approved\|rejected\|cancelled\|all` (default `pending`), `cursor`, `limit` (1-50, default 20) |
| POST   | `/access-requests/:requestId/approve`               | manage | `{ validity, note? }`; `Idempotency-Key` optional                                  |
| POST   | `/access-requests/:requestId/reject`                | manage | `{ reason }` (required, shown to the member); `Idempotency-Key` optional           |

`validity` takes one of these forms: `{ kind: 'monthly' }`, `{ kind: 'yearly' }`, `{ kind: 'days', days }`, or
`{ kind: 'until', expiresAt }`. `period` is `weekly` or `monthly`. Each grant, extension and plan change writes a
₹0 `complimentary` billing record.

Access-request review (M07-A):

```ts
// GET /access-requests -> { items: AdminAccessRequest[]; nextCursor: string | null }   (newest first)
// approve / reject     -> { request: AdminAccessRequest; subscription: null | { id; planCode; startsAt; expiresAt } }
AdminAccessRequest = {
  id: string; userId: string; member: { email: string; displayName: string };
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  requestedPlan: { code: string; name: string }; currentPlanCode: string; message: string | null;
  decidedBy: string | null; decisionNote: string | null; subscriptionId: string | null;
  createdAt: string; decidedAt: string | null; updatedAt: string;
}
```

- **Approve** grants the requested plan as a complimentary subscription for `validity` from now. When the member
  already has a complimentary subscription on a lower plan, it is upgraded instead (the M04 change-plan rule:
  superseded, then replaced). The grant or plan change, its event and ₹0 billing record, its own audit row
  (`subscription.grant` or `subscription.change_plan`), the `subscription.access_request_approve` audit row, the
  decision and the member's notice commit in one transaction; any failure rolls all of it back. `note` is internal
  (stored as the grant note and the decision note).
- Approve answers `409 CONFLICT` (`already_on_plan`) when the member's current plan (complimentary or store) is
  already the requested plan or a higher one. A store subscription on a lower plan stays, and the grant sits next to
  it. Approving or
  rejecting a decided request answers `409 INVALID_STATE_TRANSITION` (`not_pending`). An unknown id answers `404`.
- **Reject** records `reason`, writes `subscription.access_request_reject` and notifies the member. The push says
  only that the request was declined; the reason is shown in the app with the request.
- A cursor that is not a request id answers `400 VALIDATION_FAILED`.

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
windows on the member's current plan. Recorded warnings are delivered by the lifecycle pass below.

Audit actions (`AuditAction` in `modules/admin/domain/admin-audit-log.ts`):

- `subscription.grant`, `subscription.extend`, `subscription.change_plan` and `subscription.revoke`
- `subscription.allowance_policy_set` and `subscription.allowance_policy_remove`
- `subscription.feature_weight_set`
- `subscription.allowance_adjustment_create` and `subscription.allowance_adjustment_revoke`
- `subscription.access_request_approve` and `subscription.access_request_reject`

Policy and weight changes keep the previous row as inactive history and serialise per key with a transaction-scoped
advisory lock.

## Lifecycle pass and member notices (M07-A)

`SubscriptionLifecycleWorker` runs `RunSubscriptionLifecycleUseCase` in the API process every
`SUBSCRIPTION_LIFECYCLE_INTERVAL_MS` (default 60 000, 10 000-3 600 000) when `SUBSCRIPTION_LIFECYCLE_ENABLED` is true
(the default). It follows the notification dispatcher's pattern: one pass at a time per process, stopped on shutdown.
Each step is a transaction over at most 100 rows claimed with `FOR UPDATE SKIP LOCKED`, so several instances can run
it. Each pass does the following:

1. **Expiry sweep**: records elapsed live subscriptions as `expired` (event `expired`, actor `system`) and queues the
   "plan has ended" notice. An expiry recorded lazily by an administrator operation sends no notice. An auto-renewing
   store subscription is swept 24 hours after its period ends, to leave time for the renewal webhook. When another
   subscription keeps the member on the same or a higher tier, no notice is sent; otherwise the notice names the plan
   they are now on.
2. **Expiry reminder**: for `active`, non-renewing subscriptions that end within 3 days and lasted longer than 3 days,
   records `subscription_expiry_reminders (subscription_id, expires_at)` and queues "plan ends soon". An extension
   changes `expires_at`, so the new expiry gets its own reminder. No reminder is sent when another subscription
   still covers the member at that expiry on the same or a higher tier.
3. **Usage warnings**: the AI quota records each threshold crossing (default 80/90/100%; a policy may set others) in
   `ai_allowance_warning_deliveries`, once per member, plan, window and threshold (migration 0039), so a plan change
   within a window gets the new plan's own warnings, and returning to an earlier plan does not repeat its warnings.
   Before sending, the pass re-checks each crossing against the member's current plan and usage: crossings of another
   plan, or thresholds no longer reached (e.g. "all used" on Free after an upgrade to Pro), are dropped. It sends one
   notice per member and window for the highest remaining threshold, skips windows that have already reset, and sets
   `notified_at` on every crossing it handled. Crossings recorded before migration 0038 are marked as handled.

Notices are queued in the transaction that records them, so a notice is queued once. The queue is a
`notification_campaigns` row with `origin = 'system'`, `category = 'subscription'`, `created_by = NULL` and audience
`users = [member]`, due now. The existing dispatcher fans it out to the inbox and to push and retries it like an
administrator campaign. The dispatcher is woken after a pass that queued notices. System campaigns do not appear in
the administrator campaign console and cannot be cancelled from it. Without FCM configured no dispatcher runs, so
notices stay queued.

| Notice | Title (example) | Destination |
| --- | --- | --- |
| Usage 80/90% | `You have used 90% of your weekly AI allowance` | `ai_usage` |
| Usage 100% | `You have used all of your monthly AI allowance` | `ai_usage` |
| Ends soon | `Your Plus plan ends soon` | `subscription` |
| Ended | `Your Plus plan has ended` | `subscription` |
| Request approved / declined | `Your Pro request was approved` / `... was declined` | `subscription` |

The notification category `subscription` is server-only: administrator campaigns cannot use it, and members can
switch it off in their notification preferences like any other category. Destination keys `subscription` and
`ai_usage` were added to the allow-list.

Mobile follow-up (not part of M07-A): the app's inbox parser keeps only the four original categories and its
destination map lacks `subscription` and `ai_usage`, so these notices arrive as pushes but are not listed in the inbox
or routed on tap until the app adds them.

## Tests

- Unit: `tests/unit/subscriptions/` covers domain rules, admin use-case validation, authorisation and audit
  ordering, member expiry states, allowance arithmetic, cursor handling, and the access-request and notice rules
  (`lifecycle.test.ts`).
- Integration (needs PostgreSQL; see [development.md](development.md)):
  - `tests/integration/database/subscriptions-schema.test.ts`
  - `tests/integration/repositories/subscriptions.test.ts`
  - `tests/integration/repositories/ai-allowance.test.ts`
  - `tests/integration/http/subscriptions-admin.http.test.ts`, which covers every admin endpoint, its audit rows, and
    rollback when the audit insert fails
  - `tests/integration/http/subscriptions-member.http.test.ts`, which covers the member API, own-data isolation,
    expiry before the sweep and billing pagination
  - `tests/integration/http/subscriptions-lifecycle.http.test.ts`, which covers access requests (duplicates,
    concurrency, idempotency, cancellation), approve/reject with audit rows and rollback, review permissions and
    paging, and the lifecycle pass (expiry, reminders, usage warnings, inbox delivery)
  - `tests/integration/http/subscriptions-revenuecat-webhook.http.test.ts`, which covers the RevenueCat webhook (see
    [revenuecat-webhook.md](revenuecat-webhook.md#tests))

## Not built yet

- Production store integration (Google Play / App Store products, production webhook, RevenueCat REST
  reconciliation); M08-B covers the RevenueCat Test Store in development only
- Mobile inbox and tap routing for the `subscription` category (see the mobile follow-up above)
