-- Onboarding consent: an append-only, versioned record of what each member agreed to.
--
--   * 'terms': the member accepted the Terms of Service and Privacy Policy text identified by `document_version`
--     (brand/brand.json `legal.termsVersion`). Recorded in the same transaction as self-service registration. A
--     Terms row is always an acceptance; there is no "declined Terms" state because declining means no account.
--   * 'health_data': the member granted or withdrew permission for FitOnus to read and store health-platform data
--     (Health Connect / Apple Health, wearables), for text version `legal.healthDataConsentVersion`. The latest row
--     wins. user_settings.health_connect_enabled may only turn on while the latest health_data row is a grant of the
--     current version.
--
-- AI Coach memory consent is deliberately NOT stored here: it stays on coach_memories / user_settings
-- (migration 0033, privacy_coach_sharing), so withdrawing one consent never changes another.
--
-- Rows are never updated or deleted by the application (only by the account's ON DELETE CASCADE), so the history of
-- what a member agreed to, and when, is preserved. Existing members get no rows: their acceptance is unknown, not
-- assumed.

CREATE TABLE member_consents (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  consent_type     text        NOT NULL,
  document_version text        NOT NULL,
  granted          boolean     NOT NULL,
  source           text        NOT NULL,
  recorded_at      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT member_consents_type_valid CHECK (consent_type IN ('terms', 'health_data')),
  CONSTRAINT member_consents_version_valid CHECK (document_version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  CONSTRAINT member_consents_source_valid CHECK (source IN ('signup', 'app')),
  CONSTRAINT member_consents_terms_granted CHECK (consent_type <> 'terms' OR granted)
);

-- "Latest consent of this type for this member" is the only read pattern.
CREATE INDEX member_consents_user_type_recorded_idx
  ON member_consents (user_id, consent_type, recorded_at DESC, id DESC);
