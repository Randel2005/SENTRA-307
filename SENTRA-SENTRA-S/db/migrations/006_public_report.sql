-- Migration 006: Public (anonymous) incident reporting from the landing page.
-- Adds public_reporter_name to incidents so the submitter's name is stored
-- separately from the description without touching reporter_id (which stays
-- NOT NULL pointing to the system-level sysadmin user used as the proxy reporter).

ALTER TABLE incidents ADD COLUMN public_reporter_name TEXT;
ALTER TABLE incidents ADD COLUMN is_public_report INTEGER NOT NULL DEFAULT 0
  CHECK (is_public_report IN (0,1));
