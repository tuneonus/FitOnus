-- Migration 0043: Google Play subscription products through RevenueCat (Monetization M08-C).
--
-- Numbered after 0042 (exercise taxonomy, Content Management C01), which was in development at the same time.
--
-- 1. Google Play sells each plan as one subscription with two base plans. RevenueCat reports a Play purchase's
--    product as `<subscription id>:<base plan id>`, so the four Plus/Pro monthly/yearly prices are mapped under that
--    form for the store 'play_store'. Products must be created with exactly these ids
--    (mobile/docs/google-play-billing.md). Test Store mappings (0040, 0041) are unchanged.
--      fitonus_plus  base plans monthly, yearly
--      fitonus_pro   base plans monthly, yearly
-- 2. The webhook ledger records which RevenueCat app (event `app_id`) sent each event, so events from an app the
--    deployment does not accept (REVENUECAT_WEBHOOK_APP_IDS) can be traced.
--
-- Additive and idempotent: existing mappings are kept and a rerun inserts nothing.

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Google Play product mapping
-- ---------------------------------------------------------------------------------------------------------------
INSERT INTO subscription_price_provider_products (price_id, provider, store, provider_product_id)
SELECT p.id, 'revenuecat', 'play_store', m.product_id
  FROM (VALUES
          ('plus', 'monthly', 'fitonus_plus:monthly'),
          ('plus', 'yearly',  'fitonus_plus:yearly'),
          ('pro',  'monthly', 'fitonus_pro:monthly'),
          ('pro',  'yearly',  'fitonus_pro:yearly')
       ) AS m (plan_code, billing_period, product_id)
  JOIN subscription_plan_prices p
    ON p.plan_code = m.plan_code AND p.billing_period = m.billing_period AND p.currency = 'INR' AND p.is_active
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. RevenueCat app id on the webhook ledger
-- ---------------------------------------------------------------------------------------------------------------
ALTER TABLE subscription_provider_webhook_events
  ADD COLUMN IF NOT EXISTS app_id text;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'subscription_provider_webhook_events_app_id_length'
  ) THEN
    ALTER TABLE subscription_provider_webhook_events
      ADD CONSTRAINT subscription_provider_webhook_events_app_id_length
        CHECK (app_id IS NULL OR char_length(app_id) <= 200);
  END IF;
END $$;
