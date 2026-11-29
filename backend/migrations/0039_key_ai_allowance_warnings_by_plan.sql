-- Monetization M07-C: allowance warnings are recorded per plan.
--
-- ai_allowance_warning_deliveries was keyed by (user, period, period_start, threshold), so once a member crossed 80%
-- on one plan, a plan change within the same weekly or monthly window could never warn again at 80% of the new
-- plan's limit. The plan whose limit was crossed is now part of the key: each plan gets its own 80/90/100% warnings
-- in a window, each still recorded (and notified) at most once. Returning to an earlier plan in the same window does
-- not repeat its warnings.
--
-- Existing rows are kept. Each is attributed to the plan in force when it was recorded (the member's subscription
-- covering delivered_at), else the default plan. Their notified_at is unchanged, so nothing is re-sent.

ALTER TABLE ai_allowance_warning_deliveries ADD COLUMN plan_code text REFERENCES subscription_plans (code);

UPDATE ai_allowance_warning_deliveries w
   SET plan_code = COALESCE(
     (SELECT s.plan_code
        FROM user_subscriptions s
       WHERE s.user_id = w.user_id
         AND s.starts_at <= w.delivered_at
         AND s.expires_at > w.delivered_at
         AND (s.revoked_at IS NULL OR s.revoked_at > w.delivered_at)
         AND (s.ended_at IS NULL OR s.ended_at > w.delivered_at)
       ORDER BY s.starts_at DESC, s.created_at DESC
       LIMIT 1),
     (SELECT code FROM subscription_plans WHERE is_default)
   );

ALTER TABLE ai_allowance_warning_deliveries ALTER COLUMN plan_code SET NOT NULL;

ALTER TABLE ai_allowance_warning_deliveries DROP CONSTRAINT ai_allowance_warning_deliveries_pkey;
ALTER TABLE ai_allowance_warning_deliveries
  ADD PRIMARY KEY (user_id, period, period_start, plan_code, threshold);
