-- Monetization M07-A: member upgrade access requests and subscription lifecycle notifications.
--
--   * subscription_access_requests: a member asks for a higher plan; an administrator approves it (which grants or
--     upgrades a complimentary subscription in the same transaction) or rejects it. At most one pending request per
--     member (partial unique index), so a duplicate cannot be created even by concurrent requests.
--   * Lifecycle notifications reuse the push/inbox pipeline: the subscriptions module enqueues a one-member
--     notification_campaigns row with origin 'system' and category 'subscription', and the existing dispatcher fans it
--     out and delivers it. System campaigns are hidden from the administrator campaign console.
--   * subscription_expiry_reminders records the "expires soon" notice once per subscription and expiry, so an
--     extension gets a fresh reminder.
--   * ai_allowance_warning_deliveries.notified_at marks a recorded threshold crossing as handed to notifications.
--     Crossings recorded before this migration are marked as handled, so deploying does not send stale warnings.

CREATE TABLE subscription_access_requests (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  requested_plan_code text        NOT NULL REFERENCES subscription_plans (code),
  current_plan_code   text        NOT NULL REFERENCES subscription_plans (code),
  message             text,
  status              text        NOT NULL DEFAULT 'pending',
  decided_by          uuid        REFERENCES users (id) ON DELETE SET NULL,
  decided_at          timestamptz,
  decision_note       text,
  subscription_id     uuid        REFERENCES user_subscriptions (id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT subscription_access_requests_status_valid
    CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  CONSTRAINT subscription_access_requests_message_length CHECK (message IS NULL OR char_length(message) BETWEEN 1 AND 500),
  CONSTRAINT subscription_access_requests_note_length
    CHECK (decision_note IS NULL OR char_length(decision_note) BETWEEN 1 AND 500),
  CONSTRAINT subscription_access_requests_decided_consistent CHECK ((status = 'pending') = (decided_at IS NULL)),
  CONSTRAINT subscription_access_requests_decider_needs_decision
    CHECK (decided_by IS NULL OR status IN ('approved', 'rejected')),
  CONSTRAINT subscription_access_requests_rejection_has_reason CHECK (status <> 'rejected' OR decision_note IS NOT NULL),
  CONSTRAINT subscription_access_requests_grant_only_when_approved CHECK (subscription_id IS NULL OR status = 'approved'),
  CONSTRAINT subscription_access_requests_upgrade CHECK (requested_plan_code <> current_plan_code)
);

CREATE UNIQUE INDEX subscription_access_requests_one_pending_idx
  ON subscription_access_requests (user_id) WHERE status = 'pending';
CREATE INDEX subscription_access_requests_user_idx ON subscription_access_requests (user_id, created_at DESC, id DESC);
CREATE INDEX subscription_access_requests_queue_idx ON subscription_access_requests (status, created_at, id);

CREATE TABLE subscription_expiry_reminders (
  subscription_id uuid        NOT NULL REFERENCES user_subscriptions (id) ON DELETE CASCADE,
  expires_at      timestamptz NOT NULL,
  sent_at         timestamptz NOT NULL DEFAULT now(),

  PRIMARY KEY (subscription_id, expires_at)
);

ALTER TABLE ai_allowance_warning_deliveries ADD COLUMN notified_at timestamptz;
UPDATE ai_allowance_warning_deliveries SET notified_at = delivered_at;
CREATE INDEX ai_allowance_warning_deliveries_pending_idx
  ON ai_allowance_warning_deliveries (delivered_at) WHERE notified_at IS NULL;

ALTER TABLE notification_campaigns
  ADD COLUMN origin text NOT NULL DEFAULT 'admin',
  ADD CONSTRAINT notification_campaigns_origin_valid CHECK (origin IN ('admin', 'system')),
  DROP CONSTRAINT notification_campaigns_category_valid,
  ADD CONSTRAINT notification_campaigns_category_valid CHECK (
    category IN ('announcements', 'challenges', 'coach_insights', 'goal_updates', 'subscription')
  ),
  -- Only the server sends subscription notices, always to named members.
  ADD CONSTRAINT notification_campaigns_system_scope CHECK (
    (origin = 'system') = (category = 'subscription') AND (origin = 'admin' OR audience_type = 'users')
  );

ALTER TABLE notifications
  DROP CONSTRAINT notifications_category_valid,
  ADD CONSTRAINT notifications_category_valid CHECK (
    category IN ('announcements', 'challenges', 'coach_insights', 'goal_updates', 'subscription')
  );
