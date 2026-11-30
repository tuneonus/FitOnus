-- Reserved for the DEV internal-testing allowance work. PREPARED ONLY: do not apply without separate approval.
-- Schema only: existing policies keep their enforcement state and all usage counters/history are preserved.
-- The DEV values belong in database policies configured through the audited administrator API, not application code.

ALTER TABLE ai_allowance_policies ADD COLUMN is_enforced boolean NOT NULL DEFAULT true;
ALTER TABLE ai_allowance_policies DROP CONSTRAINT ai_allowance_policies_period_valid;
ALTER TABLE ai_allowance_policies ADD CONSTRAINT ai_allowance_policies_period_valid
  CHECK (period IN ('daily', 'weekly', 'monthly'));

ALTER TABLE user_ai_allowance_adjustments DROP CONSTRAINT user_ai_allowance_adjustments_period_valid;
ALTER TABLE user_ai_allowance_adjustments ADD CONSTRAINT user_ai_allowance_adjustments_period_valid
  CHECK (period IN ('daily', 'weekly', 'monthly'));

ALTER TABLE ai_allowance_warning_deliveries DROP CONSTRAINT ai_allowance_warning_deliveries_period_valid;
ALTER TABLE ai_allowance_warning_deliveries ADD CONSTRAINT ai_allowance_warning_deliveries_period_valid
  CHECK (period IN ('daily', 'weekly', 'monthly'));
ALTER TABLE ai_allowance_warning_deliveries DROP CONSTRAINT ai_allowance_warning_deliveries_boundary_valid;
ALTER TABLE ai_allowance_warning_deliveries ADD CONSTRAINT ai_allowance_warning_deliveries_boundary_valid CHECK (
  period = 'daily'
  OR (period = 'weekly' AND extract(isodow FROM period_start) = 1)
  OR (period = 'monthly' AND extract(day FROM period_start) = 1)
);

CREATE OR REPLACE FUNCTION ai_allowance_period_start(p_period text, p_at timestamptz) RETURNS date
  LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
BEGIN
  CASE p_period
    WHEN 'daily' THEN RETURN (p_at AT TIME ZONE 'UTC')::date;
    WHEN 'weekly' THEN RETURN date_trunc('week', p_at AT TIME ZONE 'UTC')::date;
    WHEN 'monthly' THEN RETURN date_trunc('month', p_at AT TIME ZONE 'UTC')::date;
    ELSE RAISE EXCEPTION 'unknown allowance period: %', p_period USING ERRCODE = 'invalid_parameter_value';
  END CASE;
END;
$$;
