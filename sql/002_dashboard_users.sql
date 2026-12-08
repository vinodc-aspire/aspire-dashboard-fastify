-- Dashboard login accounts, managed from the owner-only "Dashboard Users" page.
-- Replaces the DASHBOARD_USERS env var. Safe to re-run.
--
-- Run once per database, after 001:
--   psql "<connection>" -f sql/002_dashboard_users.sql
-- Then import the accounts that were in DASHBOARD_USERS:
--   npx tsx scripts/import-dashboard-users.ts

CREATE TABLE IF NOT EXISTS dashboard.users (
  id                  serial PRIMARY KEY,
  email               text NOT NULL UNIQUE CHECK (email = lower(btrim(email)) AND email <> ''),
  name                text NOT NULL DEFAULT '',
  role                text NOT NULL CHECK (role IN ('owner', 'admin', 'viewer')),
  password_hash       text NOT NULL,
  is_active           boolean NOT NULL DEFAULT true,
  -- Bumped on password reset, role change or disable: every token issued
  -- before that stops working on its next request.
  token_version       integer NOT NULL DEFAULT 0,
  password_changed_at timestamptz NOT NULL DEFAULT now(),
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          text,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          text
);

-- Account changes are recorded in the activity log too, with a detail line.
ALTER TABLE dashboard.activity_log ADD COLUMN IF NOT EXISTS detail text;
ALTER TABLE dashboard.activity_log DROP CONSTRAINT IF EXISTS activity_log_event_check;
ALTER TABLE dashboard.activity_log ADD CONSTRAINT activity_log_event_check CHECK (event IN (
  'login', 'login_failed', 'logout', 'page_view',
  'user_created', 'user_updated', 'user_disabled', 'user_enabled',
  'password_reset', 'password_changed'
));
