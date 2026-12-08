-- Migration 004: Incident Workflow v2
-- Adds:
--   • verification fields on incidents (verification, verification_reason)
--   • off-campus location fields (location_type, place_text, school_connection)
--   • responders table (external safety contacts, not users)
--   • incident_dispatches table (email dispatch log per responder)
-- Does NOT drop or alter existing columns; all additions are nullable/defaulted.

-- ── Incidents: verification ──────────────────────────────────────────────────
ALTER TABLE incidents ADD COLUMN verification TEXT
  CHECK (verification IN ('Verified','Not Verified') OR verification IS NULL);

ALTER TABLE incidents ADD COLUMN verification_reason TEXT;

ALTER TABLE incidents ADD COLUMN verified_by INTEGER REFERENCES users(id);

ALTER TABLE incidents ADD COLUMN verified_at TEXT;

-- ── Incidents: off-campus location ──────────────────────────────────────────
-- location_type: NULL treated as 'On Campus' for backward compat.
ALTER TABLE incidents ADD COLUMN location_type TEXT DEFAULT 'On Campus'
  CHECK (location_type IN ('On Campus','Off Campus') OR location_type IS NULL);

-- For off-campus incidents: free-text address / place name.
ALTER TABLE incidents ADD COLUMN place_text TEXT;

-- Free-text description of connection to the school.
ALTER TABLE incidents ADD COLUMN school_connection TEXT;

-- ── Responders table ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS responders (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name  TEXT NOT NULL,
  email      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone      TEXT,
  is_active  INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_responders_active ON responders(is_active);

-- ── Incident dispatches ───────────────────────────────────────────────────────
-- One row per responder per dispatch attempt.
CREATE TABLE IF NOT EXISTS incident_dispatches (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id     INTEGER NOT NULL REFERENCES incidents(id),
  responder_id    INTEGER NOT NULL REFERENCES responders(id),
  dispatched_by   INTEGER NOT NULL REFERENCES users(id),
  dispatched_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  email_status    TEXT NOT NULL DEFAULT 'pending'
                    CHECK (email_status IN ('pending','sent','failed','skipped')),
  email_error     TEXT,
  retry_of        INTEGER REFERENCES incident_dispatches(id)
);
CREATE INDEX IF NOT EXISTS idx_dispatches_incident  ON incident_dispatches(incident_id);
CREATE INDEX IF NOT EXISTS idx_dispatches_responder ON incident_dispatches(responder_id);

-- Add 'Verification' and 'Dispatch' to the entry_type CHECK on incident_activity_log.
-- SQLite does not support ALTER TABLE … DROP CONSTRAINT, so we recreate the table.
-- Data is preserved by copying it.
-- NOTE: The append-only triggers are re-created below.

-- Step 1: copy to temp
CREATE TABLE incident_activity_log_tmp AS SELECT * FROM incident_activity_log;

-- Step 2: drop triggers that reference the old table
DROP TRIGGER IF EXISTS incident_activity_no_update;
DROP TRIGGER IF EXISTS incident_activity_no_delete;

-- Step 3: drop old table
DROP TABLE incident_activity_log;

-- Step 4: re-create with expanded CHECK
CREATE TABLE incident_activity_log (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    incident_id    INTEGER NOT NULL REFERENCES incidents(id),
    actor_id       INTEGER NOT NULL REFERENCES users(id),
    entry_type     TEXT NOT NULL
                       CHECK (entry_type IN (
                         'Submitted','Status Change','Assignment','Acknowledgement',
                         'Action','Follow-Up Set','Resolution','Closure',
                         'Restriction Change','Escalation','Archive','Restore','Note',
                         'Verification','Dispatch'
                       )),
    description    TEXT NOT NULL,
    old_status     TEXT,
    new_status     TEXT,
    follow_up_date TEXT,
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_activity_incident ON incident_activity_log(incident_id);
CREATE INDEX IF NOT EXISTS idx_activity_date     ON incident_activity_log(created_at);

-- Step 5: restore data
INSERT INTO incident_activity_log
  (id, incident_id, actor_id, entry_type, description, old_status, new_status, follow_up_date, created_at)
SELECT
  id, incident_id, actor_id, entry_type, description, old_status, new_status, follow_up_date, created_at
FROM incident_activity_log_tmp;

DROP TABLE incident_activity_log_tmp;

-- Step 6: re-create append-only triggers
CREATE TRIGGER incident_activity_no_update
  BEFORE UPDATE ON incident_activity_log
BEGIN
  SELECT RAISE(ABORT, 'incident_activity_log rows are append-only and cannot be updated.');
END;

CREATE TRIGGER incident_activity_no_delete
  BEFORE DELETE ON incident_activity_log
BEGIN
  SELECT RAISE(ABORT, 'incident_activity_log rows are append-only and cannot be deleted.');
END;
