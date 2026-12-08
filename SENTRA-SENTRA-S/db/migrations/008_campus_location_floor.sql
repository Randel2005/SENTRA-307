-- Migration 008: add floor_label to campus_locations
-- Allows locations to be grouped and filtered by floor
-- (values: 'Ground Floor', '2nd Floor' … '6th Floor', or NULL).
--
-- On a fresh database the column does not exist yet and is created here.
-- SQLite has no "ADD COLUMN IF NOT EXISTS"; if the column is already present
-- (added by hand before this file was recorded in schema_migrations), the
-- migration runner in src/repositories/db.js skips the "duplicate column"
-- error for ADD COLUMN statements, so this file is safe to run either way.

ALTER TABLE campus_locations ADD COLUMN floor_label TEXT;
