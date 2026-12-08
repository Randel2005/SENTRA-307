-- Migration 009: pin for off-campus incidents.
-- The reporter can mark the spot on the Off Campus map. The server stores the
-- point and where it falls against the school's response area
-- (src/utils/response-area.js): inside it, near it (within 100 m), or outside.

ALTER TABLE incidents ADD COLUMN off_campus_lat REAL;
ALTER TABLE incidents ADD COLUMN off_campus_lng REAL;
ALTER TABLE incidents ADD COLUMN off_campus_zone TEXT
  CHECK (off_campus_zone IN ('inside','near','outside') OR off_campus_zone IS NULL);
ALTER TABLE incidents ADD COLUMN off_campus_distance_m INTEGER;  -- metres outside the boundary (0 inside)
