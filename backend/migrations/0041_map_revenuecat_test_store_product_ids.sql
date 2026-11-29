-- Migration 0041: map the RevenueCat Test Store products as they were actually created.
--
-- Migration 0040 mapped the documented identifiers (fitonus_plus_monthly, ...). The Test Store products in the
-- RevenueCat project were created as plus_monthly, plus_yearly, pro_monthly and pro_yearly, so webhook events for
-- them resolved to no product and were ignored. This adds those four identifiers for the Test Store only. The 0040
-- rows stay, so either naming works, and Google Play / App Store products still get their own rows when created.
--
-- Additive and idempotent: existing mappings are kept and a rerun inserts nothing.
INSERT INTO subscription_price_provider_products (price_id, provider, store, provider_product_id)
SELECT p.id, 'revenuecat', 'test_store', m.product_id
  FROM (VALUES
          ('plus', 'monthly', 'plus_monthly'),
          ('plus', 'yearly',  'plus_yearly'),
          ('pro',  'monthly', 'pro_monthly'),
          ('pro',  'yearly',  'pro_yearly')
       ) AS m (plan_code, billing_period, product_id)
  JOIN subscription_plan_prices p
    ON p.plan_code = m.plan_code AND p.billing_period = m.billing_period AND p.currency = 'INR' AND p.is_active
ON CONFLICT DO NOTHING;
