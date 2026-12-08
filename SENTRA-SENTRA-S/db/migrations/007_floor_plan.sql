-- Migration 007: Floor plan location fields on incidents + reminder setting.

-- Store the floor/room selected from the floor plan picker.
ALTER TABLE incidents ADD COLUMN floor_label TEXT;   -- e.g. "Ground Floor"
ALTER TABLE incidents ADD COLUMN room_label  TEXT;   -- e.g. "Room 101 — Principal's Office"

-- Unverified incident reminder threshold (minutes, default 15).
INSERT OR IGNORE INTO system_settings (key, value)
VALUES ('unverified_reminder_minutes', '15');
