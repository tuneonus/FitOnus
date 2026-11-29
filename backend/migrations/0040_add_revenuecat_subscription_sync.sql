-- Migration 0040: RevenueCat webhook synchronisation (Monetization M08-B).
--
-- 1. Complimentary and paid subscriptions may overlap. A member keeps at most one live complimentary (provider
--    'manual') subscription, and each store subscription has its own live row. Entitlement resolves to the best plan
--    among the live rows that grant access, so a purchase never cancels an administrator's grant (and vice versa),
--    and whichever lasts longer keeps serving the member when the other ends.
-- 2. A store subscription keeps its provider id across plan changes and lapses: the id is unique among LIVE rows
--    only. A superseded or expired row keeps its id for history, and the row that replaces it carries the same id.
-- 3. provider_event_at records the timestamp of the newest provider event applied to a row, so an event that
--    arrives late (webhooks are not ordered) never overwrites newer state.
-- 4. A ledger of received provider webhook events makes redelivery idempotent, including events that change
--    nothing (ignored, stale).
-- 5. RevenueCat's Test Store is a store of its own ('test_store'), and the four Test Store products are mapped to
--    the Plus/Pro monthly/yearly prices.
--
-- Additive except for the two replaced indexes. Existing rows already satisfy every new rule: before this migration
-- a member had at most one live row of any provider.

-- ---------------------------------------------------------------------------------------------------------------
-- 1 + 2. Live-row uniqueness
-- ---------------------------------------------------------------------------------------------------------------
DROP INDEX user_subscriptions_one_live_per_user_idx;
CREATE UNIQUE INDEX user_subscriptions_one_live_manual_per_user_idx
  ON user_subscriptions (user_id)
  WHERE provider = 'manual' AND status IN ('active', 'in_grace_period', 'on_hold', 'paused');
-- Entitlement reads every live row of a member.
CREATE INDEX user_subscriptions_live_by_user_idx
  ON user_subscriptions (user_id) WHERE status IN ('active', 'in_grace_period', 'on_hold', 'paused');

DROP INDEX user_subscriptions_provider_subscription_idx;
CREATE UNIQUE INDEX user_subscriptions_live_provider_subscription_idx
  ON user_subscriptions (provider, provider_subscription_id)
  WHERE provider_subscription_id IS NOT NULL AND status IN ('active', 'in_grace_period', 'on_hold', 'paused');
CREATE INDEX user_subscriptions_provider_subscription_history_idx
  ON user_subscriptions (provider, provider_subscription_id, created_at DESC)
  WHERE provider_subscription_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Ordering marker
-- ---------------------------------------------------------------------------------------------------------------
ALTER TABLE user_subscriptions
  ADD COLUMN provider_event_at timestamptz,
  ADD CONSTRAINT user_subscriptions_manual_has_no_provider_event CHECK (provider <> 'manual' OR provider_event_at IS NULL);

-- ---------------------------------------------------------------------------------------------------------------
-- 5a. Test Store
-- ---------------------------------------------------------------------------------------------------------------
ALTER TABLE user_subscriptions
  DROP CONSTRAINT user_subscriptions_store_valid,
  ADD CONSTRAINT user_subscriptions_store_valid
    CHECK (store IS NULL OR store IN ('play_store', 'app_store', 'web', 'test_store'));
ALTER TABLE subscription_price_provider_products
  DROP CONSTRAINT subscription_price_provider_products_store_valid,
  ADD CONSTRAINT subscription_price_provider_products_store_valid
    CHECK (store IS NULL OR store IN ('play_store', 'app_store', 'web', 'test_store'));
ALTER TABLE billing_records
  DROP CONSTRAINT billing_records_store_valid,
  ADD CONSTRAINT billing_records_store_valid
    CHECK (store IS NULL OR store IN ('play_store', 'app_store', 'web', 'test_store'));

-- ---------------------------------------------------------------------------------------------------------------
-- 4. Webhook event ledger
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE subscription_provider_webhook_events (
  provider        text        NOT NULL,
  event_id        text        NOT NULL,
  event_type      text        NOT NULL,
  -- The provider's own user identifier as sent (RevenueCat app_user_id). Not trusted for ownership on its own.
  provider_user_id text,
  user_id         uuid        REFERENCES users (id) ON DELETE SET NULL,
  subscription_id uuid        REFERENCES user_subscriptions (id) ON DELETE SET NULL,
  environment     text,
  store           text,
  event_at        timestamptz,
  -- applied: changed a subscription or billing history; stale: older than state already applied (billing still
  -- recorded); ignored: nothing to do (test event, other environment or store, unknown member or product).
  outcome         text        NOT NULL DEFAULT 'processing',
  outcome_reason  text,
  received_at     timestamptz NOT NULL DEFAULT now(),
  processed_at    timestamptz,

  PRIMARY KEY (provider, event_id),
  CONSTRAINT subscription_provider_webhook_events_provider_valid CHECK (provider IN ('revenuecat', 'razorpay')),
  CONSTRAINT subscription_provider_webhook_events_event_id_length CHECK (char_length(event_id) BETWEEN 1 AND 200),
  CONSTRAINT subscription_provider_webhook_events_type_length CHECK (char_length(event_type) BETWEEN 1 AND 100),
  CONSTRAINT subscription_provider_webhook_events_user_length
    CHECK (provider_user_id IS NULL OR char_length(provider_user_id) <= 200),
  CONSTRAINT subscription_provider_webhook_events_outcome_valid
    CHECK (outcome IN ('processing', 'applied', 'stale', 'ignored')),
  CONSTRAINT subscription_provider_webhook_events_reason_length
    CHECK (outcome_reason IS NULL OR char_length(outcome_reason) <= 200),
  CONSTRAINT subscription_provider_webhook_events_processed_consistent
    CHECK ((outcome = 'processing') = (processed_at IS NULL))
);

CREATE INDEX subscription_provider_webhook_events_user_idx
  ON subscription_provider_webhook_events (user_id, received_at DESC) WHERE user_id IS NOT NULL;
CREATE INDEX subscription_provider_webhook_events_received_idx
  ON subscription_provider_webhook_events (received_at DESC);

-- ---------------------------------------------------------------------------------------------------------------
-- 5b. Test Store product mapping (identifiers from mobile/docs/revenuecat-test-store.md)
-- ---------------------------------------------------------------------------------------------------------------
-- Google Play products get their own rows (store 'play_store') when they are created.
INSERT INTO subscription_price_provider_products (price_id, provider, store, provider_product_id)
SELECT p.id, 'revenuecat', 'test_store', m.product_id
  FROM (VALUES
          ('plus', 'monthly', 'fitonus_plus_monthly'),
          ('plus', 'yearly',  'fitonus_plus_yearly'),
          ('pro',  'monthly', 'fitonus_pro_monthly'),
          ('pro',  'yearly',  'fitonus_pro_yearly')
       ) AS m (plan_code, billing_period, product_id)
  JOIN subscription_plan_prices p
    ON p.plan_code = m.plan_code AND p.billing_period = m.billing_period AND p.currency = 'INR' AND p.is_active
ON CONFLICT DO NOTHING;
