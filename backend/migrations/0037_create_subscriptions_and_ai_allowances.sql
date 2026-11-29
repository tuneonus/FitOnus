-- Migration 0037: subscription plans, prices, member subscriptions, billing records and AI allowance policies
-- (Monetization M01).
--
-- Additive: new tables, one new SQL function, and one new column on the existing AI quota ledger (user_ai_usage).
-- There is no second usage ledger: user_ai_usage gains allowance_units (weighted units charged against the plan
-- allowance) next to its existing request_count (daily abuse limits, unchanged). Weekly and monthly allowances are
-- the sum of allowance_units over UTC period boundaries. Token counts and API cost stay in gemini_usage_events
-- (admin-facing only); there is no token quota.
--
-- Design rules:
--   * Ownership key is users.id. A member with no live subscription is on the default plan (free); free is never
--     stored as a subscription row.
--   * Provider-neutral: every provider-specific identifier lives in generic (provider, provider_*_id) columns, so
--     RevenueCat (Google Play) and Razorpay can be added later without schema changes. 'manual' is the admin.
--   * Money is stored as integer minor units (paise) with an ISO 4217 currency code. Never floats.
--   * Expiry is enforced by readers comparing expires_at with now(); a periodic sweep only records the transition
--     to 'expired'. So an access check never depends on the sweep having run.
--   * Members are hard-deleted (account deletion). Subscriptions, events and allowance rows go with the member;
--     billing records are kept for accounting with user_id set to NULL.
--   * Administrator actions are also written to admin_audit_logs (existing table) by the application.

-- ---------------------------------------------------------------------------------------------------------------
-- Plans
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE subscription_plans (
  code        text        PRIMARY KEY,
  name        text        NOT NULL,
  description text,
  -- Orders plans for upgrade/downgrade decisions: higher rank = higher tier.
  tier_rank   smallint    NOT NULL,
  -- The plan every member without a live subscription is on. Exactly one active plan is the default.
  is_default  boolean     NOT NULL DEFAULT false,
  is_active   boolean     NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT subscription_plans_code_format CHECK (code ~ '^[a-z][a-z0-9_]{1,31}$'),
  CONSTRAINT subscription_plans_name_length CHECK (char_length(name) BETWEEN 1 AND 60),
  CONSTRAINT subscription_plans_description_length CHECK (description IS NULL OR char_length(description) <= 500),
  CONSTRAINT subscription_plans_tier_rank_valid CHECK (tier_rank >= 0),
  CONSTRAINT subscription_plans_default_is_active CHECK (NOT is_default OR is_active),
  CONSTRAINT subscription_plans_tier_rank_unique UNIQUE (tier_rank)
);

CREATE UNIQUE INDEX subscription_plans_single_default_idx ON subscription_plans (is_default) WHERE is_default;

INSERT INTO subscription_plans (code, name, description, tier_rank, is_default) VALUES
  ('free', 'Free', 'Core tracking with a basic AI allowance.', 0, true),
  ('plus', 'Plus', 'A larger AI allowance.', 1, false),
  ('pro',  'Pro',  'The largest AI allowance.', 2, false);

-- ---------------------------------------------------------------------------------------------------------------
-- Prices (configurable; history is kept by deactivating a row and inserting a new one, never by editing amounts)
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE subscription_plan_prices (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_code      text        NOT NULL REFERENCES subscription_plans (code),
  billing_period text        NOT NULL,
  currency       char(3)     NOT NULL DEFAULT 'INR',
  amount_minor   bigint      NOT NULL,
  is_active      boolean     NOT NULL DEFAULT true,
  deactivated_at timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT subscription_plan_prices_period_valid CHECK (billing_period IN ('monthly', 'yearly')),
  CONSTRAINT subscription_plan_prices_currency_format CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT subscription_plan_prices_amount_valid CHECK (amount_minor >= 0),
  CONSTRAINT subscription_plan_prices_deactivated_consistent CHECK (is_active = (deactivated_at IS NULL)),
  -- Target of the composite foreign key on user_subscriptions: a subscription's price must belong to its plan
  -- and billing period.
  CONSTRAINT subscription_plan_prices_id_plan_period_unique UNIQUE (id, plan_code, billing_period)
);

-- One live price per plan, period and currency.
CREATE UNIQUE INDEX subscription_plan_prices_active_idx
  ON subscription_plan_prices (plan_code, billing_period, currency) WHERE is_active;

-- Free has no price rows: it is never purchased. Amounts are in paise.
INSERT INTO subscription_plan_prices (plan_code, billing_period, currency, amount_minor) VALUES
  ('plus', 'monthly', 'INR',   9900),
  ('plus', 'yearly',  'INR',  99900),
  ('pro',  'monthly', 'INR',  19900),
  ('pro',  'yearly',  'INR', 199900);

-- Maps a price to a payment provider's product identifier (for example a RevenueCat / Google Play product id or a
-- Razorpay plan id), so incoming provider events resolve to a plan and period. Empty until a provider is added.
CREATE TABLE subscription_price_provider_products (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  price_id            uuid        NOT NULL REFERENCES subscription_plan_prices (id) ON DELETE CASCADE,
  provider            text        NOT NULL,
  -- Store behind the provider, when the provider spans several (RevenueCat: play_store, app_store).
  store               text,
  provider_product_id text        NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT subscription_price_provider_products_provider_valid CHECK (provider IN ('revenuecat', 'razorpay')),
  CONSTRAINT subscription_price_provider_products_store_valid
    CHECK (store IS NULL OR store IN ('play_store', 'app_store', 'web')),
  CONSTRAINT subscription_price_provider_products_product_length
    CHECK (char_length(provider_product_id) BETWEEN 1 AND 200)
);

CREATE UNIQUE INDEX subscription_price_provider_products_unique_idx
  ON subscription_price_provider_products (provider, COALESCE(store, ''), provider_product_id);
CREATE INDEX subscription_price_provider_products_price_idx ON subscription_price_provider_products (price_id);

-- ---------------------------------------------------------------------------------------------------------------
-- Member subscriptions
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE user_subscriptions (
  id                       uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                  uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  plan_code                text        NOT NULL REFERENCES subscription_plans (code),
  -- NULL for complimentary grants and custom validity; otherwise the price that was bought.
  price_id                 uuid,
  billing_period           text        NOT NULL,
  grant_type               text        NOT NULL,
  provider                 text        NOT NULL,
  store                    text,
  provider_subscription_id text,
  provider_customer_id     text,
  status                   text        NOT NULL DEFAULT 'active',
  starts_at                timestamptz NOT NULL DEFAULT now(),
  -- Access ends here unless renewed or extended. Always set: no open-ended grants.
  expires_at               timestamptz NOT NULL,
  auto_renew               boolean     NOT NULL DEFAULT false,
  cancelled_at             timestamptz,
  ended_at                 timestamptz,
  revoked_at               timestamptz,
  revoked_by               uuid        REFERENCES users (id) ON DELETE SET NULL,
  revoke_reason            text,
  granted_by               uuid        REFERENCES users (id) ON DELETE SET NULL,
  grant_note               text,
  -- The subscription this one replaced (upgrade, downgrade, or a paid plan taking over a complimentary one).
  replaces_subscription_id uuid        REFERENCES user_subscriptions (id) ON DELETE SET NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT user_subscriptions_price_matches_plan
    FOREIGN KEY (price_id, plan_code, billing_period)
    REFERENCES subscription_plan_prices (id, plan_code, billing_period),
  CONSTRAINT user_subscriptions_period_valid CHECK (billing_period IN ('monthly', 'yearly', 'custom')),
  CONSTRAINT user_subscriptions_custom_has_no_price CHECK (billing_period <> 'custom' OR price_id IS NULL),
  CONSTRAINT user_subscriptions_grant_type_valid CHECK (grant_type IN ('complimentary', 'paid', 'trial')),
  CONSTRAINT user_subscriptions_provider_valid CHECK (provider IN ('manual', 'revenuecat', 'razorpay')),
  -- Only an administrator grants complimentary access, and an admin grant is never a paid purchase.
  CONSTRAINT user_subscriptions_complimentary_is_manual CHECK ((grant_type = 'complimentary') = (provider = 'manual')),
  CONSTRAINT user_subscriptions_store_valid CHECK (store IS NULL OR store IN ('play_store', 'app_store', 'web')),
  CONSTRAINT user_subscriptions_manual_has_no_provider_ids CHECK (
    provider <> 'manual' OR (store IS NULL AND provider_subscription_id IS NULL AND provider_customer_id IS NULL)
  ),
  CONSTRAINT user_subscriptions_provider_id_length
    CHECK (provider_subscription_id IS NULL OR char_length(provider_subscription_id) BETWEEN 1 AND 200),
  CONSTRAINT user_subscriptions_customer_id_length
    CHECK (provider_customer_id IS NULL OR char_length(provider_customer_id) BETWEEN 1 AND 200),
  -- active / in_grace_period grant access (while expires_at is in the future); on_hold / paused are live but
  -- grant no access; expired / revoked / superseded are terminal.
  CONSTRAINT user_subscriptions_status_valid CHECK (
    status IN ('active', 'in_grace_period', 'on_hold', 'paused', 'expired', 'revoked', 'superseded')
  ),
  CONSTRAINT user_subscriptions_validity CHECK (expires_at > starts_at),
  CONSTRAINT user_subscriptions_cancel_stops_renewal CHECK (cancelled_at IS NULL OR NOT auto_renew),
  CONSTRAINT user_subscriptions_manual_never_renews CHECK (provider <> 'manual' OR NOT auto_renew),
  CONSTRAINT user_subscriptions_revoked_consistent CHECK ((status = 'revoked') = (revoked_at IS NOT NULL)),
  CONSTRAINT user_subscriptions_revoke_reason_length
    CHECK (revoke_reason IS NULL OR char_length(revoke_reason) BETWEEN 1 AND 500),
  CONSTRAINT user_subscriptions_grant_note_length CHECK (grant_note IS NULL OR char_length(grant_note) <= 500),
  CONSTRAINT user_subscriptions_ended_consistent
    CHECK ((status IN ('expired', 'revoked', 'superseded')) = (ended_at IS NOT NULL)),
  CONSTRAINT user_subscriptions_not_self_replacing CHECK (replaces_subscription_id IS DISTINCT FROM id)
);

-- At most one live subscription per member: upgrades and extensions change or supersede it, never add a second.
CREATE UNIQUE INDEX user_subscriptions_one_live_per_user_idx
  ON user_subscriptions (user_id) WHERE status IN ('active', 'in_grace_period', 'on_hold', 'paused');
CREATE INDEX user_subscriptions_user_history_idx ON user_subscriptions (user_id, created_at DESC);
-- Feeds the expiry sweep.
CREATE INDEX user_subscriptions_live_expiry_idx
  ON user_subscriptions (expires_at) WHERE status IN ('active', 'in_grace_period', 'on_hold', 'paused');
CREATE UNIQUE INDEX user_subscriptions_provider_subscription_idx
  ON user_subscriptions (provider, provider_subscription_id) WHERE provider_subscription_id IS NOT NULL;
CREATE INDEX user_subscriptions_plan_idx ON user_subscriptions (plan_code);

-- ---------------------------------------------------------------------------------------------------------------
-- Subscription event history (append-only)
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE subscription_events (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id   uuid        NOT NULL REFERENCES user_subscriptions (id) ON DELETE CASCADE,
  user_id           uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  event_type        text        NOT NULL,
  actor_type        text        NOT NULL,
  actor_user_id     uuid        REFERENCES users (id) ON DELETE SET NULL,
  from_plan_code    text        REFERENCES subscription_plans (code),
  to_plan_code      text        REFERENCES subscription_plans (code),
  from_status       text,
  to_status         text,
  from_expires_at   timestamptz,
  to_expires_at     timestamptz,
  -- Set for provider webhooks; unique per provider so a redelivered webhook is recorded once.
  provider          text,
  provider_event_id text,
  reason            text,
  details           jsonb       NOT NULL DEFAULT '{}'::jsonb,
  occurred_at       timestamptz NOT NULL DEFAULT now(),
  created_at        timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT subscription_events_type_valid CHECK (event_type IN (
    'granted', 'purchased', 'renewed', 'extended', 'upgraded', 'downgraded', 'cancelled', 'uncancelled',
    'grace_period_started', 'on_hold', 'paused', 'resumed', 'billing_issue', 'refunded', 'expired', 'revoked',
    'superseded'
  )),
  CONSTRAINT subscription_events_actor_valid CHECK (actor_type IN ('admin', 'system', 'provider', 'member')),
  CONSTRAINT subscription_events_provider_valid CHECK (provider IS NULL OR provider IN ('revenuecat', 'razorpay')),
  CONSTRAINT subscription_events_provider_event_has_provider CHECK (provider_event_id IS NULL OR provider IS NOT NULL),
  CONSTRAINT subscription_events_provider_event_length
    CHECK (provider_event_id IS NULL OR char_length(provider_event_id) BETWEEN 1 AND 200),
  CONSTRAINT subscription_events_reason_length CHECK (reason IS NULL OR char_length(reason) <= 500),
  CONSTRAINT subscription_events_details_object CHECK (jsonb_typeof(details) = 'object')
);

CREATE INDEX subscription_events_subscription_idx ON subscription_events (subscription_id, occurred_at DESC);
CREATE INDEX subscription_events_user_idx ON subscription_events (user_id, occurred_at DESC);
CREATE UNIQUE INDEX subscription_events_provider_event_idx
  ON subscription_events (provider, provider_event_id) WHERE provider_event_id IS NOT NULL;

-- History is never rewritten. Deletes are still allowed so account deletion can cascade.
CREATE FUNCTION subscription_events_reject_update() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'subscription_events is append-only' USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER subscription_events_append_only
  BEFORE UPDATE ON subscription_events
  FOR EACH ROW EXECUTE FUNCTION subscription_events_reject_update();

-- ---------------------------------------------------------------------------------------------------------------
-- Billing records (provider-neutral; kept after account deletion)
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE billing_records (
  id                      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                 uuid        REFERENCES users (id) ON DELETE SET NULL,
  subscription_id         uuid        REFERENCES user_subscriptions (id) ON DELETE SET NULL,
  plan_code               text        REFERENCES subscription_plans (code),
  price_id                uuid        REFERENCES subscription_plan_prices (id) ON DELETE SET NULL,
  -- A refund points at the payment it refunds.
  related_record_id       uuid        REFERENCES billing_records (id) ON DELETE SET NULL,
  record_type             text        NOT NULL,
  status                  text        NOT NULL,
  provider                text        NOT NULL,
  store                   text,
  provider_transaction_id text,
  provider_order_id       text,
  currency                char(3)     NOT NULL DEFAULT 'INR',
  amount_minor            bigint      NOT NULL DEFAULT 0,
  tax_minor               bigint      NOT NULL DEFAULT 0,
  refunded_minor          bigint      NOT NULL DEFAULT 0,
  period_start            timestamptz,
  period_end              timestamptz,
  description             text,
  metadata                jsonb       NOT NULL DEFAULT '{}'::jsonb,
  recorded_by             uuid        REFERENCES users (id) ON DELETE SET NULL,
  occurred_at             timestamptz NOT NULL DEFAULT now(),
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT billing_records_type_valid CHECK (record_type IN ('payment', 'refund', 'complimentary', 'adjustment')),
  CONSTRAINT billing_records_status_valid CHECK (
    status IN ('pending', 'succeeded', 'failed', 'refunded', 'partially_refunded', 'void')
  ),
  CONSTRAINT billing_records_provider_valid CHECK (provider IN ('manual', 'revenuecat', 'razorpay')),
  CONSTRAINT billing_records_store_valid CHECK (store IS NULL OR store IN ('play_store', 'app_store', 'web')),
  CONSTRAINT billing_records_currency_format CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT billing_records_amounts_valid
    CHECK (amount_minor >= 0 AND tax_minor >= 0 AND refunded_minor >= 0 AND refunded_minor <= amount_minor),
  CONSTRAINT billing_records_complimentary_is_free
    CHECK (record_type <> 'complimentary' OR (amount_minor = 0 AND tax_minor = 0 AND provider = 'manual')),
  CONSTRAINT billing_records_period_valid
    CHECK (period_start IS NULL OR period_end IS NULL OR period_end > period_start),
  CONSTRAINT billing_records_transaction_id_length
    CHECK (provider_transaction_id IS NULL OR char_length(provider_transaction_id) BETWEEN 1 AND 200),
  CONSTRAINT billing_records_order_id_length
    CHECK (provider_order_id IS NULL OR char_length(provider_order_id) BETWEEN 1 AND 200),
  CONSTRAINT billing_records_description_length CHECK (description IS NULL OR char_length(description) <= 500),
  CONSTRAINT billing_records_metadata_object CHECK (jsonb_typeof(metadata) = 'object'),
  CONSTRAINT billing_records_not_self_related CHECK (related_record_id IS DISTINCT FROM id)
);

CREATE INDEX billing_records_user_idx ON billing_records (user_id, occurred_at DESC) WHERE user_id IS NOT NULL;
CREATE INDEX billing_records_subscription_idx ON billing_records (subscription_id) WHERE subscription_id IS NOT NULL;
CREATE INDEX billing_records_occurred_at_idx ON billing_records (occurred_at DESC);
-- Idempotency for provider transactions (webhooks and receipt validation may report the same one twice).
CREATE UNIQUE INDEX billing_records_provider_transaction_idx
  ON billing_records (provider, provider_transaction_id) WHERE provider_transaction_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------------------------
-- AI allowance: weighted units on the existing ledger
-- ---------------------------------------------------------------------------------------------------------------
-- Two separate counts on the same ledger row (user, UTC day, feature), so there is still exactly one usage ledger:
--   * request_count (existing): every admitted request, semantic-cache hits included. It drives the existing
--     per-feature and total DAILY abuse limits and is unchanged.
--   * allowance_units (new): the units charged against the member's plan allowance. A request is charged the
--     feature's active weight at the moment it is admitted; a semantic-cache hit is charged 0. Because the charged
--     amount is stored, later weight changes never rewrite history.
-- Existing rows get 0 units: usage before monetization does not count against an allowance.

-- Weight per AI feature, in allowance units per request. A change deactivates the current row and inserts a new one,
-- so every weight that was ever applied is kept. action_type matches user_ai_usage_action_type_check.
CREATE TABLE ai_feature_unit_weights (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  action_type    text        NOT NULL,
  units          integer     NOT NULL,
  is_active      boolean     NOT NULL DEFAULT true,
  deactivated_at timestamptz,
  created_by     uuid        REFERENCES users (id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT ai_feature_unit_weights_action_type_valid
    CHECK (action_type IN ('coach_chat', 'meal_photo', 'voice_meal', 'workout_generator')),
  CONSTRAINT ai_feature_unit_weights_units_valid CHECK (units BETWEEN 0 AND 1000),
  CONSTRAINT ai_feature_unit_weights_deactivated_consistent CHECK (is_active = (deactivated_at IS NULL))
);

CREATE UNIQUE INDEX ai_feature_unit_weights_active_idx ON ai_feature_unit_weights (action_type) WHERE is_active;
CREATE INDEX ai_feature_unit_weights_history_idx ON ai_feature_unit_weights (action_type, created_at DESC);

INSERT INTO ai_feature_unit_weights (action_type, units) VALUES
  ('coach_chat',        1),
  ('voice_meal',        2),
  ('meal_photo',        3),
  ('workout_generator', 5);

-- The constant default makes ADD COLUMN a metadata-only change; every existing ledger statement names its
-- columns, so current code is unaffected. usage_date's default becomes the UTC day (no code path relies on it:
-- the repository writes usage_date explicitly; moving that to the UTC day is M03 work).
ALTER TABLE user_ai_usage
  ADD COLUMN allowance_units integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT user_ai_usage_allowance_units_nonnegative CHECK (allowance_units >= 0),
  ALTER COLUMN usage_date SET DEFAULT ((now() AT TIME ZONE 'UTC')::date);

-- UTC period boundaries, independent of the session timezone: weekly = Monday 00:00 UTC (ISO week), monthly =
-- the 1st 00:00 UTC. The period's usage is the sum of user_ai_usage rows with usage_date in
-- [period_start, next period_start). Yearly subscriptions use the monthly policy, so they reset every month.
CREATE FUNCTION ai_allowance_period_start(p_period text, p_at timestamptz) RETURNS date
  LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
BEGIN
  CASE p_period
    WHEN 'weekly' THEN RETURN date_trunc('week', p_at AT TIME ZONE 'UTC')::date;
    WHEN 'monthly' THEN RETURN date_trunc('month', p_at AT TIME ZONE 'UTC')::date;
    ELSE RAISE EXCEPTION 'unknown allowance period: %', p_period USING ERRCODE = 'invalid_parameter_value';
  END CASE;
END;
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- AI allowance policies (one shared unit allowance across all AI features, per plan)
-- ---------------------------------------------------------------------------------------------------------------
-- A plan may have a weekly cap, a monthly cap, or both. No limits are seeded: they are a product decision.
-- Until a plan has a policy, only the existing daily limits apply.
CREATE TABLE ai_allowance_policies (
  id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_code          text        NOT NULL REFERENCES subscription_plans (code),
  period             text        NOT NULL,
  unit_limit         integer     NOT NULL,
  -- Percentages of unit_limit at which the member is warned.
  warning_thresholds smallint[]  NOT NULL DEFAULT '{80,90,100}',
  is_active          boolean     NOT NULL DEFAULT true,
  created_by         uuid        REFERENCES users (id) ON DELETE SET NULL,
  updated_by         uuid        REFERENCES users (id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT ai_allowance_policies_period_valid CHECK (period IN ('weekly', 'monthly')),
  CONSTRAINT ai_allowance_policies_limit_valid CHECK (unit_limit >= 0),
  CONSTRAINT ai_allowance_policies_thresholds_valid CHECK (
    cardinality(warning_thresholds) BETWEEN 1 AND 10
    AND array_position(warning_thresholds, NULL) IS NULL
    AND 1 <= ALL (warning_thresholds)
    AND 100 >= ALL (warning_thresholds)
  )
);

CREATE UNIQUE INDEX ai_allowance_policies_active_idx ON ai_allowance_policies (plan_code, period) WHERE is_active;

-- Per-member exceptions, in units. 'override' replaces the plan's unit_limit for that period while it is in force
-- (when several overlap, the most recently created wins); 'bonus' adds units to the allowance of every period
-- window that overlaps [starts_at, ends_at), so a bonus must end.
CREATE TABLE user_ai_allowance_adjustments (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  adjustment_type text        NOT NULL,
  period          text        NOT NULL,
  unit_amount     integer     NOT NULL,
  starts_at       timestamptz NOT NULL DEFAULT now(),
  ends_at         timestamptz,
  reason          text        NOT NULL,
  created_by      uuid        REFERENCES users (id) ON DELETE SET NULL,
  revoked_at      timestamptz,
  revoked_by      uuid        REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT user_ai_allowance_adjustments_type_valid CHECK (adjustment_type IN ('bonus', 'override')),
  CONSTRAINT user_ai_allowance_adjustments_period_valid CHECK (period IN ('weekly', 'monthly')),
  CONSTRAINT user_ai_allowance_adjustments_amount_valid CHECK (
    unit_amount >= 0 AND (adjustment_type <> 'bonus' OR unit_amount > 0)
  ),
  CONSTRAINT user_ai_allowance_adjustments_bonus_ends CHECK (adjustment_type <> 'bonus' OR ends_at IS NOT NULL),
  CONSTRAINT user_ai_allowance_adjustments_window_valid CHECK (ends_at IS NULL OR ends_at > starts_at),
  CONSTRAINT user_ai_allowance_adjustments_reason_length CHECK (char_length(reason) BETWEEN 1 AND 500),
  CONSTRAINT user_ai_allowance_adjustments_revoked_by_needs_revoked_at CHECK (revoked_by IS NULL OR revoked_at IS NOT NULL)
);

CREATE INDEX user_ai_allowance_adjustments_user_idx
  ON user_ai_allowance_adjustments (user_id, period, starts_at DESC) WHERE revoked_at IS NULL;

-- Records each usage warning sent, so a member is warned once per threshold per period. period_start must be a
-- UTC period boundary (a Monday for weekly, the 1st for monthly), i.e. a value ai_allowance_period_start returns.
CREATE TABLE ai_allowance_warning_deliveries (
  user_id      uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  period       text        NOT NULL,
  period_start date        NOT NULL,
  threshold    smallint    NOT NULL,
  delivered_at timestamptz NOT NULL DEFAULT now(),

  PRIMARY KEY (user_id, period, period_start, threshold),
  CONSTRAINT ai_allowance_warning_deliveries_period_valid CHECK (period IN ('weekly', 'monthly')),
  CONSTRAINT ai_allowance_warning_deliveries_boundary_valid CHECK (
    (period = 'weekly' AND extract(isodow FROM period_start) = 1)
    OR (period = 'monthly' AND extract(day FROM period_start) = 1)
  ),
  CONSTRAINT ai_allowance_warning_deliveries_threshold_valid CHECK (threshold BETWEEN 1 AND 100)
);
