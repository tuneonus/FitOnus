# RevenueCat webhook (M08-B, M08-C)

The webhook turns RevenueCat purchase events into FitOnus store subscriptions and billing records. It handles the
RevenueCat Test Store (M08-B) and Google Play sandbox purchases (M08-C). The mobile side is described in
[mobile/docs/revenuecat-test-store.md](../../mobile/docs/revenuecat-test-store.md) and
[mobile/docs/google-play-billing.md](../../mobile/docs/google-play-billing.md), which also has the step-by-step Play
Console and RevenueCat setup. Plans, entitlement and allowances are described in [subscriptions.md](subscriptions.md).

Migrations `0040_add_revenuecat_subscription_sync.sql`, `0041_map_revenuecat_test_store_product_ids.sql` and
`0043_map_google_play_subscription_products.sql` are required. 0040 and 0041 are applied to Neon DEV only. 0043 has
been applied only to local throwaway databases, not to Neon DEV or PROD.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `REVENUECAT_WEBHOOK_AUTHORIZATION` | unset | The exact `Authorization` header value set on the RevenueCat webhook. At least 32 characters. When unset, the route is not mounted (`404`). |
| `REVENUECAT_WEBHOOK_SIGNING_SECRET` | unset | Optional. RevenueCat's *HMAC webhook signing* secret. When set, every request must also carry a valid `X-RevenueCat-Webhook-Signature`. |
| `REVENUECAT_WEBHOOK_ENVIRONMENTS` | `SANDBOX` | `SANDBOX` or `PRODUCTION`: the RevenueCat `environment` this deployment applies. Test Store and Google Play license-tester purchases are sandbox data. |
| `REVENUECAT_WEBHOOK_STORES` | `TEST_STORE` | Comma-separated RevenueCat `store` values to apply. Development with Google Play: `TEST_STORE,PLAY_STORE`. |
| `REVENUECAT_WEBHOOK_APP_IDS` | unset (any app) | Comma-separated RevenueCat app ids (*Project settings → Apps → App ID*, the event's `app_id`). When set, events from other apps, or without an app id, are ignored (`app_not_accepted`). |

Sandbox purchases never reach production data. Configuration fails when:

- `SANDBOX` and `PRODUCTION` are both accepted (any `NODE_ENV`): one deployment and its database take sandbox or real
  purchases, never both.
- `TEST_STORE` is accepted together with `PRODUCTION`.
- `NODE_ENV=production` and `SANDBOX` or `TEST_STORE` is accepted, or `REVENUECAT_WEBHOOK_APP_IDS` is empty. The
  production server must name the production app, so purchases in the development package (`com.tuneonus.onusfit`),
  even real ones, never change production members once the production package (`com.tuneonus.fitonus`) exists.

Events are filtered in this order: `TEST` event, app, environment, store. Each mismatch is answered `200` and recorded
as `ignored`, so RevenueCat does not retry. Configure the RevenueCat webhook itself with the same environment and app
filters (see the mobile guide), so most of these never arrive.

Generate the authorization value with `openssl rand -hex 32` and prefix it with `Bearer ` (for example
`Bearer 3f9c…`). Put the same string in the backend `.env` and in RevenueCat. Never commit it.

## RevenueCat dashboard

1. *Project → Integrations → Webhooks → Add new webhook*.
2. **Webhook URL**: `https://<dev-backend-host>/api/v1/webhooks/revenuecat`. RevenueCat must be able to reach it, so a
   local backend needs a tunnel (for example `cloudflared tunnel --url http://localhost:3000`).
3. **Authorization header value**: the `REVENUECAT_WEBHOOK_AUTHORIZATION` string.
4. **Environment**: *Sandbox* only for the development backend. **App**: the development app(s) only (the Test Store
   app and the `com.tuneonus.onusfit` Play app). A production backend gets its own webhook: *Production* only, the
   production app only.
5. Optional: turn on *HMAC webhook signing* and copy the secret into `REVENUECAT_WEBHOOK_SIGNING_SECRET`. RevenueCat
   shows the secret only once. Rotating it invalidates the old one immediately, so update the backend first.
6. Leave all event types selected. Use *Send test event*. The backend answers `200` with
   `{ "outcome": "ignored", "reason": "test_event" }`.

The Test Store product identifiers must match the mapping in `subscription_price_provider_products` (provider
`revenuecat`, store `test_store`). Migration 0040 seeded the `fitonus_*` identifiers. The RevenueCat project's Test Store
products were created without the prefix, so migration 0041 adds those. Both sets map to the same prices:

| Product ID (0041, in use) | Product ID (0040) | Plan | Period | Catalogue price |
| --- | --- | --- | --- | --- |
| `plus_monthly` | `fitonus_plus_monthly` | Plus | monthly | ₹99 |
| `plus_yearly` | `fitonus_plus_yearly` | Plus | yearly | ₹999 |
| `pro_monthly` | `fitonus_pro_monthly` | Pro | monthly | ₹199 |
| `pro_yearly` | `fitonus_pro_yearly` | Pro | yearly | ₹1,999 |

Google Play products (store `play_store`, migration 0043) are one subscription per plan with a `monthly` and a
`yearly` base plan. RevenueCat reports a Play product as `<subscription id>:<base plan id>`:

| Play subscription | Base plan | RevenueCat product ID | Plan | Period |
| --- | --- | --- | --- | --- |
| `fitonus_plus` | `monthly` | `fitonus_plus:monthly` | Plus | monthly |
| `fitonus_plus` | `yearly` | `fitonus_plus:yearly` | Plus | yearly |
| `fitonus_pro` | `monthly` | `fitonus_pro:monthly` | Pro | monthly |
| `fitonus_pro` | `yearly` | `fitonus_pro:yearly` | Pro | yearly |

A product that is not in the tables is acknowledged and ignored (`unknown_product`) and logged as a warning. A Play
product without a base plan suffix (imported the pre-2023 "backwards compatible" way) is ignored as
`play_product_without_base_plan`. Add a mapping row (a new migration) to support another product id. Play product ids
are scoped to the package, so the production package can reuse these ids; its products are mapped by the same rows.

## Request handling

`POST /api/v1/webhooks/revenuecat` is a public route with its own authentication:

1. The `Authorization` header is compared in constant time before the body is read. A wrong or missing value
   answers `401`.
2. When a signing secret is configured, the HMAC-SHA256 of `"<t>.<raw body>"` must match `v1`, and `t` must be
   within 5 minutes of the server clock. Otherwise the route answers `401`. The route keeps the exact body bytes for
   this check (`rawBody` in `shared/http/route.ts`). Its body limit is 256 KB.
3. A body that is not a RevenueCat envelope (`{ api_version, event: { id, type, event_timestamp_ms, … } }`) answers
   `400`. Unknown fields and unknown event types are accepted.
4. Every recorded event answers `200`, including ignored, stale and duplicate events, so RevenueCat stops retrying.
   A processing failure answers `5xx`. The whole transaction is rolled back, and RevenueCat retries (5 times over
   about 80 minutes; the dashboard can resend).

The response is `{ success, data: { outcome, reason }, message }` with `outcome` one of `applied`, `stale`,
`ignored` or `duplicate`.

### Processing (one transaction per event)

`ProcessRevenueCatEventUseCase` (`application/use-cases/revenuecat-webhook.ts`):

1. **Idempotency.** The event id is inserted into `subscription_provider_webhook_events` (primary key
   `(provider, event_id)`). A redelivery, or a concurrent duplicate that waits for the first transaction, inserts
   nothing and returns `duplicate`. Each row ends with an `outcome` and `outcome_reason`.
2. **Filters.** `TEST` events, other apps (when `REVENUECAT_WEBHOOK_APP_IDS` is set), other environments, other stores, unsupported types (`TRANSFER`,
   `NON_RENEWING_PURCHASE`, `TEMPORARY_ENTITLEMENT_GRANT`, …), unknown members and unknown products are recorded as
   `ignored`.
3. **Member.** The first of `app_user_id`, `original_app_user_id` and `aliases` that is a UUID of an existing user.
   The app logs RevenueCat in with `users.id` and never anonymously, so anonymous ids never match. A store
   subscription already owned by another member is never moved (`belongs_to_another_member`).
4. **Store subscription.** It is keyed by `original_transaction_id`, or by `transaction_id` when that is missing.
   The member is locked (shared with administrator changes), and the newest row for that key is row-locked.
5. **Ordering.** RevenueCat does not guarantee order. Each row keeps `provider_event_at`, the `event_timestamp_ms` of
   the newest event applied to it. An older event is `stale`: it changes no state, but its payment or refund is still
   recorded.
6. **State.** The event's state is applied (`domain/revenuecat.ts`, `desiredState`):

| Event | Result |
| --- | --- |
| `INITIAL_PURCHASE`, `RENEWAL` | `active`, expiry from `expiration_at_ms`, auto-renew on, payment recorded |
| `UNCANCELLATION` | auto-renew back on |
| `SUBSCRIPTION_EXTENDED` | new expiry; renewal choice unchanged |
| `CANCELLATION` (`UNSUBSCRIBE`, `BILLING_ERROR`, …) | auto-renew off, `cancelled_at` set; access continues to the period end |
| `CANCELLATION` with `CUSTOMER_SUPPORT` or a negative price (refund) | `revoked` now; refund record; payment marked `refunded`/`partially_refunded`; "plan has ended" notice |
| `REFUND_REVERSED` | access restored in a new row; the refund record becomes `void` and the payment `succeeded` |
| `BILLING_ISSUE` | `in_grace_period` until `grace_period_expiration_at_ms` (access kept); without a grace period `on_hold` (no access) |
| `EXPIRATION` | `expired`; "plan has ended" notice |
| `SUBSCRIPTION_PAUSED` | recorded; access kept to the period end; auto-renew off |
| `PRODUCT_CHANGE` | recorded only (`product_change_pending`); the plan moves when an event for the new product arrives |

   - An event that reports a different product than the live row (a Plus→Pro renewal, monthly→yearly) supersedes the
     row and creates a new one with `replaces_subscription_id`. The new row's event is `upgraded` or `downgraded`.
   - Terminal rows are never rewritten. A renewal of a lapsed subscription (expired by the store or by the sweep, or
     refunded) creates a new row that replaces the old one.
   - An ending event for a subscription not seen yet (its purchase event is late) is stored as an ended row, so the
     late purchase is stale and grants nothing.
   - Each state change appends a `subscription_events` row with actor `provider` and `provider_event_id`.
7. **Billing.** Payments are `billing_records` of type `payment`, provider `revenuecat`, store `test_store`, unique by
   `provider_transaction_id`. Amounts come from `price_in_purchased_currency` and `currency`, converted to minor
   units by the currency's ISO exponent (₹99 → 9900). When RevenueCat sends no price, the catalogue price is used and
   `metadata.priceSource` is `catalogue`. A zero amount (free trial) records nothing.

### Overlap with complimentary grants

Migration 0040 allows a member one live complimentary (`manual`) subscription plus their store subscriptions at the
same time. Entitlement resolves to the best plan among the live rows that grant access: the higher tier first; at
the same tier, the store subscription; then the later expiry. As a result:

- A purchase never shortens or replaces an administrator's grant, and a grant never cancels a purchase.
- When the paid plan lapses, is refunded or goes on hold, a grant that is still valid keeps serving the member. The
  "plan has ended" notice names the plan they are on now. When the remaining subscription keeps the same or a higher
  tier, no "ends soon" or "has ended" notice is sent.
- Administrators can still grant, extend, change and revoke only the complimentary subscription. A store subscription
  is changed only by its provider.
- The AI allowance follows the resolved plan, as before.

### Expiry sweep and auto-renewing store subscriptions

Access to a store subscription ends at `expires_at` at read time. The expiry sweep waits 24 hours
(`PROVIDER_RENEWAL_WAIT_MS`) before it records `expired` for an auto-renewing store subscription, because the
renewal webhook can arrive after the period ends. Non-renewing (cancelled) store subscriptions and complimentary
grants are swept as before.

## Google Play specifics

- **Price.** Play reports the price the member paid in their currency (`price_in_purchased_currency`, `currency`).
  The billing record keeps it; INR is converted to paise. Sandbox renewals are accelerated (a monthly base plan
  renews every 5 minutes for testers).
- **Grace period and account hold.** `BILLING_ISSUE` with `grace_period_expiration_at_ms` keeps access
  (`in_grace_period`); without one the row is `on_hold`. Play's account hold ends in `RENEWAL` (recovered) or
  `EXPIRATION`.
- **Pause.** `SUBSCRIPTION_PAUSED` turns auto-renew off; access lasts to the period end, then `EXPIRATION`; resuming
  sends `RENEWAL`.
- **Plan changes.** The app replaces the active Play subscription (upgrade or longer period: immediately with time
  proration; downgrade or shorter period: deferred to the renewal date). RevenueCat sends `PRODUCT_CHANGE`
  (informational, ignored here) and, when the change takes effect, `INITIAL_PURCHASE` for the new product. If the new
  purchase keeps the old `original_transaction_id`, the row is superseded by the new plan; otherwise the new purchase is
  a row of its own and the old row ends on its `EXPIRATION`. While both are live the better plan wins, and the expiry
  sweep closes an old row that never receives `EXPIRATION` after the 24-hour renewal wait.
- **Ownership.** Restores keep purchases with the original app user id, so a Play account shared by two FitOnus
  accounts never moves a subscription (`belongs_to_another_member`).

## Verifying in development

1. Apply migrations 0040, 0041 and 0043 to the development database only after reviewing them. Do not run `npm run db:migrate` with the
   Neon URL in `backend/.env` unless you mean to.
2. Set the variables above, start the backend and expose it through a tunnel.
3. Buy Plus in the development build (see the mobile guide). The app polls `GET /subscriptions/me` and should report
   "You're on Plus now." Check `subscription_provider_webhook_events` for `outcome = 'applied'`.
4. Test Store monthly products renew every 5 minutes, up to 5 times, then expire. This exercises `RENEWAL` and
   `EXPIRATION`. Cancel and refund from the RevenueCat dashboard (*Customers → member*).
5. Google Play: follow the test plan in the mobile Google Play guide. Check `subscription_provider_webhook_events` for
   `store = 'PLAY_STORE'`, `environment = 'SANDBOX'` and the expected `app_id`.

## Tests

- `tests/unit/subscriptions/revenuecat.test.ts`: event classification, user and transaction mapping, minor units,
  desired states, Play product ids, signature checks and configuration guards (environment mixing, app ids).
- `tests/integration/http/subscriptions-revenuecat-webhook.http.test.ts`: authentication, ignored events, purchase,
  duplicate delivery, renewal, out-of-order delivery, early expiration, grace period and on-hold, product changes,
  refund and reversal, expiry and resubscription, the sweep's renewal wait, ownership, aliases, and overlap with
  complimentary grants and access requests; Google Play sandbox purchase, renewal, base-plan change, legacy product
  ids, and the app id filter.

## Not covered

- Calling RevenueCat's REST API (`GET /subscribers`) to reconcile. RevenueCat recommends it; it needs a secret API key
  and is not needed for sandbox testing.
- `TRANSFER` (restores are set to keep purchases with the original app user id), non-renewing purchases, temporary
  entitlement grants.
- App Store products, production webhooks and real payments. Production waits for the `com.tuneonus.fitonus`
  package migration.
- Linking a Play replacement purchase to the old one by `linkedPurchaseToken` (RevenueCat does not send it).
