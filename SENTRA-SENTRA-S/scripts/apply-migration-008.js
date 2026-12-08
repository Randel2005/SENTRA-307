'use strict';
/**
 * scripts/apply-migration-008.js
 *
 * One-off repair for databases created before migration 008: makes sure
 * campus_locations.floor_label exists, records 008 in schema_migrations, and
 * fills floor_label for the seeded campus locations.
 *
 * Run from the project root:  node scripts/apply-migration-008.js
 */
const db = require('../src/repositories/db');   // also runs pending migrations

const MIGRATION_008 = '008_campus_location_floor.sql';

// Check schema_migrations columns
const migCols = db.prepare('PRAGMA table_info(schema_migrations)').all().map(c => c.name);
console.log('schema_migrations columns:', migCols.join(', '));

// Apply floor_label column if missing
const hasFl = db.prepare('PRAGMA table_info(campus_locations)').all().some(c => c.name === 'floor_label');
if (!hasFl) {
  db.exec('ALTER TABLE campus_locations ADD COLUMN floor_label TEXT');
  console.log('Added floor_label column.');
} else {
  console.log('floor_label column already present.');
}

// Record 008 so the migration runner never retries its ALTER TABLE
const recorded = db.prepare('INSERT OR IGNORE INTO schema_migrations (filename) VALUES (?)').run(MIGRATION_008).changes;
console.log(recorded ? `Recorded ${MIGRATION_008} in schema_migrations.` : `${MIGRATION_008} already recorded.`);

// Update floor_label on seeded locations
const floorMap = {
  'SHS Faculty Room':'Ground Floor','Room 107':'Ground Floor',
  'Room 108 — SHS Computer Lab':'Ground Floor','Room 109':'Ground Floor',
  "Principal's Office":'Ground Floor',"Director's Office":'Ground Floor',
  'Room 110-B':'Ground Floor','Room 110-A — Clinic':'Ground Floor',
  "Accounting & Registrar's Office":'Ground Floor','Quadrangle':'Ground Floor',
  'Scholarship Office':'Ground Floor','Mezzanine 1':'Ground Floor',
  'TESDA Office':'Ground Floor','Mezzanine 2':'Ground Floor',
  'Playgroup Clinic':'Ground Floor','Restrooms (Ground Floor)':'Ground Floor',
  'RNG Bank':'Ground Floor','HR Office':'Ground Floor',
  'Chapel':'Ground Floor','Locker Area (Ground Floor)':'Ground Floor',
  'Room 201':'2nd Floor','Room 202':'2nd Floor','Room 203':'2nd Floor',
  'Room 204':'2nd Floor','Room 205':'2nd Floor','Room 209':'2nd Floor',
  'Room 210':'2nd Floor','Restrooms (2nd Floor — Male)':'2nd Floor',
  'Restrooms (2nd Floor — Female)':'2nd Floor',
  'Room 301':'3rd Floor','Room 302':'3rd Floor','Room 303':'3rd Floor',
  'Room 304':'3rd Floor','Room 305-A':'3rd Floor','Room 305-B':'3rd Floor',
  'Room 306':'3rd Floor','Room 307':'3rd Floor','Room 308':'3rd Floor',
  'Room 309':'3rd Floor','Room 310':'3rd Floor',
  'Restrooms (3rd Floor — Male)':'3rd Floor','Restrooms (3rd Floor — Female)':'3rd Floor',
  'Room 407':'4th Floor','Room 410':'4th Floor','Education Department':'4th Floor',
  'SAO':'4th Floor','Criminology Department':'4th Floor',
  'Crime Lab — Criminology Dept.':'4th Floor','Resto Bar':'4th Floor',
  'Bistro':'4th Floor','Locker Area (4th Floor)':'4th Floor',
  'College Computer Lab — IT Dept.':'4th Floor','H.M. & T.M. Department':'4th Floor',
  'Kitchen 1':'4th Floor','Restrooms (4th Floor — Male)':'4th Floor',
  'Restrooms (4th Floor — Female)':'4th Floor',
  'Audio Visual Room 1':'5th Floor','Audio Visual Room 2':'5th Floor',
  'Audio Visual Room 3':'5th Floor','Dressing Room':'5th Floor',
  'Hotel Room':'5th Floor','Room 503':'5th Floor','Room 510':'5th Floor',
  'College Library':'5th Floor','Locker Area (5th Floor)':'5th Floor',
  'Restrooms (5th Floor — Male)':'5th Floor','Restrooms (5th Floor — Female)':'5th Floor',
  'Restrooms (5th Floor — M/F)':'5th Floor',
  'Room 601':'6th Floor','Room 602':'6th Floor','Room 603':'6th Floor',
  'Room 604':'6th Floor','Room 605':'6th Floor','Room 606':'6th Floor',
  'Room 607':'6th Floor','Room 607/606':'6th Floor','Room 608':'6th Floor',
  'Room 609':'6th Floor','Room 610':'6th Floor',
  'Restrooms (6th Floor — Male)':'6th Floor','Restrooms (6th Floor — Female)':'6th Floor',
};

const upd = db.prepare('UPDATE campus_locations SET floor_label=? WHERE name=? AND (floor_label IS NULL OR floor_label != ?)');
let updated = 0;
for (const [name, floor] of Object.entries(floorMap)) {
  updated += upd.run(floor, name, floor).changes;
}
console.log(`Updated ${updated} rows with floor_label.`);

// Verify
const sample = db.prepare("SELECT name, floor_label FROM campus_locations WHERE floor_label IS NOT NULL LIMIT 5").all();
console.log('Sample:', sample);

db.close();
