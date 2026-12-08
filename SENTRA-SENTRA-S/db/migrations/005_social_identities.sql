-- Migration 005: Social login identities
-- • Adds social_identities table (provider + provider_user_id → user).
-- • Makes users.password_hash nullable for social-only accounts.

-- Disable FK checks while we rebuild the users table.
PRAGMA foreign_keys = OFF;

-- Step 1: Create new users table (password_hash nullable).
DROP TABLE IF EXISTS users_new;

CREATE TABLE users_new (
    id                      INTEGER PRIMARY KEY AUTOINCREMENT,
    username                TEXT NOT NULL UNIQUE COLLATE NOCASE,
    email                   TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash           TEXT,
    full_name               TEXT NOT NULL,
    id_number               TEXT,
    role_id                 INTEGER NOT NULL REFERENCES roles(id),
    status                  TEXT NOT NULL DEFAULT 'Pending'
                                CHECK (status IN ('Pending','Active','Inactive','Rejected')),
    password_reset_required INTEGER NOT NULL DEFAULT 0 CHECK (password_reset_required IN (0,1)),
    student_record_id       INTEGER UNIQUE REFERENCES students(id),
    rejection_reason        TEXT,
    requested_role          TEXT CHECK (requested_role IN ('teacher','guidance','safetyofficer','student') OR requested_role IS NULL),
    created_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
    updated_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- Copy all existing users (best-effort: include requested_role if column exists,
-- otherwise fall back to NULL — SQLite PRAGMA table_info not usable in pure SQL,
-- so we just list what we know exists in every migration up to this point).
INSERT INTO users_new
  (id, username, email, password_hash, full_name, id_number, role_id, status,
   password_reset_required, student_record_id, rejection_reason, requested_role,
   created_at, updated_at)
SELECT
  id, username, email, password_hash, full_name, id_number, role_id, status,
  password_reset_required, student_record_id, rejection_reason,
  CASE WHEN typeof(requested_role) != 'null' THEN requested_role ELSE NULL END,
  created_at, updated_at
FROM users;

DROP TABLE users;
ALTER TABLE users_new RENAME TO users;

CREATE INDEX IF NOT EXISTS idx_users_role   ON users(role_id);
CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);

-- Step 2: Social identities table.
CREATE TABLE IF NOT EXISTS social_identities (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id          INTEGER NOT NULL REFERENCES users(id),
    provider         TEXT NOT NULL CHECK (provider IN ('google','facebook')),
    provider_user_id TEXT NOT NULL,
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
    UNIQUE (provider, provider_user_id)
);
CREATE INDEX IF NOT EXISTS idx_social_user ON social_identities(user_id);

-- Re-enable FK checks.
PRAGMA foreign_keys = ON;
