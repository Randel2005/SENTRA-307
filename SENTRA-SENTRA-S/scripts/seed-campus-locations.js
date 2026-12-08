'use strict';
/**
 * scripts/seed-campus-locations.js
 *
 * Seeds the campus locations shown on the floor plans (public/floor_*.svg):
 * 81 rooms across the Ground to 6th floors, each with its floor_label.
 * Each name matches the data-room value of its room shape in the floor-plan
 * SVG, so picking a room on the map selects this location in the incident form.
 *
 * Safe to run more than once: a location whose name already exists is left as
 * it is, except that a missing floor_label is filled in.
 *
 * Run from the project root:  node scripts/seed-campus-locations.js
 */

const db = require('../src/repositories/db');   // runs pending migrations (incl. 008)

const LOCATIONS = [
  // Ground Floor
  { name: 'SHS Faculty Room', floor_label: 'Ground Floor', description: 'Senior High School faculty room' },
  { name: 'Room 107', floor_label: 'Ground Floor', description: 'Ground floor classroom' },
  { name: 'Room 108 — SHS Computer Lab', floor_label: 'Ground Floor', description: 'SHS computer laboratory' },
  { name: 'Room 109', floor_label: 'Ground Floor', description: 'Ground floor classroom' },
  { name: 'Principal\'s Office', floor_label: 'Ground Floor', description: 'School principal\'s office' },
  { name: 'Director\'s Office', floor_label: 'Ground Floor', description: 'School director\'s office' },
  { name: 'Room 110-B', floor_label: 'Ground Floor', description: 'Ground floor room 110-B' },
  { name: 'Room 110-A — Clinic', floor_label: 'Ground Floor', description: 'School clinic' },
  { name: 'Accounting & Registrar\'s Office', floor_label: 'Ground Floor', description: 'Accounting and registrar services' },
  { name: 'Quadrangle', floor_label: 'Ground Floor', description: 'Main quadrangle / outdoor area' },
  { name: 'Scholarship Office', floor_label: 'Ground Floor', description: 'Scholarship services office' },
  { name: 'Mezzanine 1', floor_label: 'Ground Floor', description: 'Ground floor mezzanine 1' },
  { name: 'TESDA Office', floor_label: 'Ground Floor', description: 'TESDA office' },
  { name: 'Mezzanine 2', floor_label: 'Ground Floor', description: 'Ground floor mezzanine 2' },
  { name: 'Playgroup Clinic', floor_label: 'Ground Floor', description: 'Playgroup clinic area' },
  { name: 'Restrooms (Ground Floor)', floor_label: 'Ground Floor', description: 'Ground floor restrooms' },
  { name: 'RNG Bank', floor_label: 'Ground Floor', description: 'RNG bank area' },
  { name: 'HR Office', floor_label: 'Ground Floor', description: 'Human resources office' },
  { name: 'Chapel', floor_label: 'Ground Floor', description: 'School chapel' },
  { name: 'Locker Area (Ground Floor)', floor_label: 'Ground Floor', description: 'Ground floor locker area' },
  // 2nd Floor
  { name: 'Room 201', floor_label: '2nd Floor', description: '2nd floor classroom' },
  { name: 'Room 202', floor_label: '2nd Floor', description: '2nd floor classroom' },
  { name: 'Room 203', floor_label: '2nd Floor', description: '2nd floor classroom' },
  { name: 'Room 204', floor_label: '2nd Floor', description: '2nd floor classroom' },
  { name: 'Room 205', floor_label: '2nd Floor', description: '2nd floor classroom' },
  { name: 'Room 209', floor_label: '2nd Floor', description: '2nd floor large classroom' },
  { name: 'Room 210', floor_label: '2nd Floor', description: '2nd floor classroom' },
  { name: 'Restrooms (2nd Floor — Male)', floor_label: '2nd Floor', description: '2nd floor male restroom' },
  { name: 'Restrooms (2nd Floor — Female)', floor_label: '2nd Floor', description: '2nd floor female restroom' },
  // 3rd Floor
  { name: 'Room 301', floor_label: '3rd Floor', description: '3rd floor classroom' },
  { name: 'Room 302', floor_label: '3rd Floor', description: '3rd floor classroom' },
  { name: 'Room 303', floor_label: '3rd Floor', description: '3rd floor classroom' },
  { name: 'Room 304', floor_label: '3rd Floor', description: '3rd floor classroom' },
  { name: 'Room 305-A', floor_label: '3rd Floor', description: '3rd floor room 305-A' },
  { name: 'Room 305-B', floor_label: '3rd Floor', description: '3rd floor room 305-B' },
  { name: 'Room 306', floor_label: '3rd Floor', description: '3rd floor classroom' },
  { name: 'Room 307', floor_label: '3rd Floor', description: '3rd floor classroom' },
  { name: 'Room 308', floor_label: '3rd Floor', description: '3rd floor classroom' },
  { name: 'Room 309', floor_label: '3rd Floor', description: '3rd floor classroom' },
  { name: 'Room 310', floor_label: '3rd Floor', description: '3rd floor classroom' },
  { name: 'Restrooms (3rd Floor — Male)', floor_label: '3rd Floor', description: '3rd floor male restroom' },
  { name: 'Restrooms (3rd Floor — Female)', floor_label: '3rd Floor', description: '3rd floor female restroom' },
  // 4th Floor
  { name: 'Room 407', floor_label: '4th Floor', description: '4th floor classroom' },
  { name: 'Room 410', floor_label: '4th Floor', description: '4th floor classroom' },
  { name: 'Education Department', floor_label: '4th Floor', description: 'Education department office' },
  { name: 'SAO', floor_label: '4th Floor', description: 'Student Affairs Office' },
  { name: 'Criminology Department', floor_label: '4th Floor', description: 'Criminology department area' },
  { name: 'Crime Lab — Criminology Dept.', floor_label: '4th Floor', description: 'Criminology crime laboratory' },
  { name: 'Resto Bar', floor_label: '4th Floor', description: 'Hospitality management resto bar' },
  { name: 'Bistro', floor_label: '4th Floor', description: 'Hospitality management bistro' },
  { name: 'Locker Area (4th Floor)', floor_label: '4th Floor', description: '4th floor locker area' },
  { name: 'College Computer Lab — IT Dept.', floor_label: '4th Floor', description: 'College computer laboratory / IT department' },
  { name: 'H.M. & T.M. Department', floor_label: '4th Floor', description: 'Hospitality Management and Tourism Management department' },
  { name: 'Kitchen 1', floor_label: '4th Floor', description: 'Hospitality management kitchen 1' },
  { name: 'Restrooms (4th Floor — Male)', floor_label: '4th Floor', description: '4th floor male restroom' },
  { name: 'Restrooms (4th Floor — Female)', floor_label: '4th Floor', description: '4th floor female restroom' },
  // 5th Floor
  { name: 'Audio Visual Room 1', floor_label: '5th Floor', description: '5th floor audio visual room 1' },
  { name: 'Audio Visual Room 2', floor_label: '5th Floor', description: '5th floor audio visual room 2' },
  { name: 'Audio Visual Room 3', floor_label: '5th Floor', description: '5th floor audio visual room 3' },
  { name: 'Dressing Room', floor_label: '5th Floor', description: '5th floor dressing room' },
  { name: 'Hotel Room', floor_label: '5th Floor', description: 'Hospitality management hotel room mock-up' },
  { name: 'Room 503', floor_label: '5th Floor', description: '5th floor classroom' },
  { name: 'Room 510', floor_label: '5th Floor', description: '5th floor classroom' },
  { name: 'College Library', floor_label: '5th Floor', description: 'College library' },
  { name: 'Locker Area (5th Floor)', floor_label: '5th Floor', description: '5th floor locker area' },
  { name: 'Restrooms (5th Floor — Male)', floor_label: '5th Floor', description: '5th floor male restroom' },
  { name: 'Restrooms (5th Floor — Female)', floor_label: '5th Floor', description: '5th floor female restroom' },
  { name: 'Restrooms (5th Floor — M/F)', floor_label: '5th Floor', description: '5th floor mixed restrooms' },
  // 6th Floor
  { name: 'Room 601', floor_label: '6th Floor', description: '6th floor classroom' },
  { name: 'Room 602', floor_label: '6th Floor', description: '6th floor classroom' },
  { name: 'Room 603', floor_label: '6th Floor', description: '6th floor classroom' },
  { name: 'Room 604', floor_label: '6th Floor', description: '6th floor classroom' },
  { name: 'Room 605', floor_label: '6th Floor', description: '6th floor classroom' },
  { name: 'Room 606', floor_label: '6th Floor', description: '6th floor classroom' },
  { name: 'Room 607', floor_label: '6th Floor', description: '6th floor classroom' },
  { name: 'Room 607/606', floor_label: '6th Floor', description: '6th floor combined room 607/606' },
  { name: 'Room 608', floor_label: '6th Floor', description: '6th floor classroom' },
  { name: 'Room 609', floor_label: '6th Floor', description: '6th floor classroom' },
  { name: 'Room 610', floor_label: '6th Floor', description: '6th floor classroom' },
  { name: 'Restrooms (6th Floor — Male)', floor_label: '6th Floor', description: '6th floor male restroom' },
  { name: 'Restrooms (6th Floor — Female)', floor_label: '6th Floor', description: '6th floor female restroom' },
];

function seedCampusLocations() {
  const insert = db.prepare(`
    INSERT INTO campus_locations (name, description, floor_label)
    VALUES (?, ?, ?)
    ON CONFLICT(name) DO NOTHING
  `);
  const fillFloor = db.prepare(
    'UPDATE campus_locations SET floor_label = ? WHERE name = ? AND floor_label IS NULL'
  );

  let inserted = 0;
  let floorsFilled = 0;
  db.transaction(() => {
    for (const loc of LOCATIONS) {
      inserted     += insert.run(loc.name, loc.description, loc.floor_label).changes;
      floorsFilled += fillFloor.run(loc.floor_label, loc.name).changes;
    }
  })();
  return { inserted, floorsFilled, total: LOCATIONS.length };
}

if (require.main === module) {
  try {
    const r = seedCampusLocations();
    console.log(`Campus locations: ${r.inserted} inserted, ${r.floorsFilled} floor labels filled, ` +
      `${r.total - r.inserted} already present.`);
  } finally {
    db.close();
  }
}

module.exports = { LOCATIONS, seedCampusLocations };
