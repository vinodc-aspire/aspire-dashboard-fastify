-- Login / activity tracker for the executive dashboard.
-- Lives in its own schema so nothing in nodeapi is touched. Safe to re-run.
--
-- Run once per database:
--   psql "<connection>" -f sql/001_dashboard_activity.sql

CREATE SCHEMA IF NOT EXISTS dashboard;

CREATE TABLE IF NOT EXISTS dashboard.activity_log (
  id          bigserial PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  -- Dashboard account email. For failed logins this is whatever was typed.
  email       text NOT NULL,
  event       text NOT NULL CHECK (event IN ('login', 'login_failed', 'logout', 'page_view')),
  path        text,          -- page_view: the dashboard page opened
  ip          text,
  user_agent  text
);

CREATE INDEX IF NOT EXISTS activity_log_at_idx       ON dashboard.activity_log (at DESC);
CREATE INDEX IF NOT EXISTS activity_log_email_at_idx ON dashboard.activity_log (email, at DESC);
CREATE INDEX IF NOT EXISTS activity_log_event_at_idx ON dashboard.activity_log (event, at DESC);
