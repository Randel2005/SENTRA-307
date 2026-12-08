'use strict';

// "Submit Incident Report" on the landing page, without an account
// (src/routes/public-report.routes.js and the shared checks in
// src/utils/incident-input.js).
//
// Each test file runs in its own process, so this file's reports are the only
// ones counted by the 5-per-hour limit; the last test uses that up on purpose.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { db, ROOT, makeUser, startServer } = require('./helpers');

const GIMENEZ   = [10.2440016, 123.7943764];  // Gimenez Street, beside the school (inside the line)
const CEBU_CITY = [10.3157000, 123.8854000];  // far outside

let srv, catId, inactiveCatId, roomId, hiddenRoomId, proxyId;
const daysAgo = n => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

function report(fields) {
  return srv.call(null, 'POST', '/api/public/report', {
    category_id: catId, incident_date: daysAgo(1), incident_time: '10:30',
    description: 'Public report (fake test data)',
    ...fields,
  });
}

before(async () => {
  srv = await startServer();
  makeUser('sysadmin', 'Public Report Admin');
  makeUser('schoolhead', 'Public Report Head');
  proxyId = db.prepare(`SELECT id FROM users WHERE role_id = (SELECT id FROM roles WHERE name = 'sysadmin') ORDER BY id LIMIT 1`).get().id;

  catId = db.prepare('SELECT id FROM incident_categories WHERE is_active = 1 ORDER BY id LIMIT 1').get().id;
  inactiveCatId = db.prepare("INSERT INTO incident_categories (name, is_active) VALUES ('Retired category (test)', 0)").run().lastInsertRowid;
  roomId = db.prepare("INSERT INTO campus_locations (name, floor_label, coord_x, coord_y) VALUES ('Room 101 (test)', 'Ground Floor', 12.5, 40)").run().lastInsertRowid;
  hiddenRoomId = db.prepare("INSERT INTO campus_locations (name, floor_label, is_active) VALUES ('Closed Room (test)', '2nd Floor', 0)").run().lastInsertRowid;
});

after(() => srv && srv.close());

test('the form data loads without signing in, and only what the form needs', async () => {
  const cats = await srv.call(null, 'GET', '/api/public/categories');
  assert.equal(cats.status, 200);
  assert.ok(cats.body.data.length > 0);
  assert.ok(cats.body.data.every(c => Object.keys(c).sort().join() === 'id,name'));
  assert.ok(!cats.body.data.some(c => c.id === Number(inactiveCatId)), 'inactive categories are left out');

  const locs = await srv.call(null, 'GET', '/api/public/campus-locations');
  assert.equal(locs.status, 200);
  const room = locs.body.data.find(l => l.id === Number(roomId));
  assert.deepEqual(room, { id: Number(roomId), name: 'Room 101 (test)', floor_label: 'Ground Floor' });
  assert.ok(!locs.body.data.some(l => l.id === Number(hiddenRoomId)), 'inactive locations are left out');

  const plan = await srv.call(null, 'GET', '/api/public/floorplans/ground');
  assert.equal(plan.status, 200);
  assert.equal(plan.body.label, 'Ground Floor');
  assert.match(plan.body.svg, /<svg[\s>]/);
  assert.doesNotMatch(plan.body.svg, /<script/i);
  assert.equal((await srv.call(null, 'GET', '/api/public/floorplans/7')).status, 404);
  assert.equal((await srv.call(null, 'GET', '/api/public/floorplans/constructor')).status, 404);

  const area = await srv.call(null, 'GET', '/api/public/response-area');
  assert.equal(area.status, 200);
  assert.ok(area.body.polygon.length >= 3);

  const place = await srv.call(null, 'GET', `/api/public/response-area/place?lat=${GIMENEZ[0]}&lng=${GIMENEZ[1]}`);
  assert.equal(place.status, 200);
  assert.match(place.body.address, /^Gimenez Street/);
  assert.equal(place.body.zone, 'inside');
  assert.equal((await srv.call(null, 'GET', '/api/public/response-area/place?lat=x&lng=1')).status, 400);

  // The signed-in versions still need a login
  assert.equal((await srv.call(null, 'GET', '/api/campus-locations?active_only=true')).status, 401);
  assert.equal((await srv.call(null, 'GET', '/api/incident-categories?active_only=true')).status, 401);
});

test('an on-campus report keeps the floor plan room, campus location, parties and name', async () => {
  const r = await report({
    reporter_name: '  Juan Tester  ',
    location_type: 'On Campus',
    location_text: 'Ground Floor — Room 101 (test)',
    floor_label: 'Ground Floor', room_label: 'Room 101 (test)',
    campus_location_id: roomId,
    parties: [{ party_text: 'Unknown visitor' }, { party_text: '  ' }, { party_text: 'Guard on duty' }],
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.reference_number, /^INC-\d{4}-\d{4}$/);

  const inc = db.prepare('SELECT * FROM incidents WHERE reference_number = ?').get(r.body.reference_number);
  assert.equal(inc.is_public_report, 1);
  assert.equal(inc.public_reporter_name, 'Juan Tester');
  assert.equal(inc.reporter_id, proxyId);
  assert.equal(inc.location_type, 'On Campus');
  assert.equal(inc.floor_label, 'Ground Floor');
  assert.equal(inc.room_label, 'Room 101 (test)');
  assert.equal(inc.campus_location_id, Number(roomId));
  assert.equal(inc.status, 'Submitted');

  const parties = db.prepare('SELECT student_id, party_text FROM incident_parties WHERE incident_id = ? ORDER BY id').all(inc.id);
  assert.deepEqual(parties.map(p => ({ ...p })), [
    { student_id: null, party_text: 'Unknown visitor' },
    { student_id: null, party_text: 'Guard on duty' },
  ]);

  // Admins and the school head get a notification that opens the incident
  const notes = db.prepare(`SELECT n.link, n.message, r.name AS role FROM notifications n
    JOIN users u ON u.id = n.user_id JOIN roles r ON r.id = u.role_id WHERE n.title = ?`).all(`Public Report: ${inc.reference_number}`);
  assert.ok(notes.some(n => n.role === 'sysadmin'));
  assert.ok(notes.some(n => n.role === 'schoolhead'));
  for (const n of notes) {
    assert.equal(n.link, `/incidents/${inc.id}`);
    assert.match(n.message, /Ground Floor — Room 101 \(test\)/);
    assert.match(n.message, /Juan Tester/);
  }
});

test('an off-campus report with only a pin gets its address from the pin; no name is anonymous', async () => {
  const r = await report({
    location_type: 'Off Campus',
    place_text: '',
    location_text: 'ignored off campus',
    off_campus_lat: CEBU_CITY[0], off_campus_lng: CEBU_CITY[1],
    floor_label: 'Ground Floor', room_label: 'Room 101 (test)', campus_location_id: roomId,
    school_connection: 'Students on a field trip',
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));

  const inc = db.prepare('SELECT * FROM incidents WHERE reference_number = ?').get(r.body.reference_number);
  assert.equal(inc.location_type, 'Off Campus');
  assert.match(inc.place_text, /^About \d+\.\d km north-east of St\. Cecilia's College/);
  assert.equal(inc.location_text, inc.place_text);
  assert.equal(inc.off_campus_zone, 'outside');
  assert.ok(inc.off_campus_distance_m > 1000);
  assert.equal(inc.school_connection, 'Students on a field trip');
  assert.equal(inc.floor_label, null);
  assert.equal(inc.room_label, null);
  assert.equal(inc.campus_location_id, null);
  assert.equal(inc.public_reporter_name, null);

  const shown = db.prepare(`SELECT CASE WHEN is_public_report = 1 THEN COALESCE(public_reporter_name, 'Anonymous (Public)') END AS who FROM incidents WHERE id = ?`).get(inc.id);
  assert.equal(shown.who, 'Anonymous (Public)');

  const note = db.prepare('SELECT message FROM notifications WHERE title = ? LIMIT 1').get(`Public Report: ${inc.reference_number}`);
  assert.match(note.message, /OUTSIDE response area/);
  assert.match(note.message, /anonymous reporter/);
});

test('reports with missing or bad fields are refused, with the same messages as signed-in reports', async () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM incidents').get().n;
  const cases = [
    [{ location_text: '' }, 400, /location_text, and description are required/],
    [{ location_text: 'Gym', description: '   ' }, 400, /description are required/],
    [{ location_text: 'Gym', category_id: '' }, 400, /category_id/],
    [{ location_text: 'Gym', incident_date: daysAgo(-3) }, 422, /future/],
    [{ location_text: 'Gym', category_id: inactiveCatId }, 400, /not active/],
    [{ location_text: 'Gym', category_id: 999999 }, 400, /Invalid category/],
    [{ location_text: 'Gym', campus_location_id: hiddenRoomId }, 400, /Invalid or inactive campus location/],
    [{ location_text: 'Gym', floor_label: '9th Floor' }, 400, /Invalid floor_label/],
    [{ location_type: 'Off Campus', place_text: '' }, 400, /map pin is required/],
    [{ location_type: 'Off Campus', off_campus_lat: GIMENEZ[0] }, 400, /must be sent together/],
    [{ location_type: 'Off Campus', off_campus_lat: 99, off_campus_lng: 1 }, 400, /./],
    [{ location_text: 'Gym', parties: [{ student_id: 1 }] }, 400, /may not link student records/],
    [{ location_text: 'Gym', parties: 'Juan' }, 400, /must be a list/],
    [{ location_text: 'Gym', parties: Array.from({ length: 21 }, (_, i) => ({ party_text: `P${i}` })) }, 400, /At most 20/],
    [{ location_text: 'Gym', parties: [{ party_text: 'x'.repeat(201) }] }, 400, /at most 200 characters/],
  ];
  for (const [fields, status, message] of cases) {
    const r = await report(fields);
    assert.equal(r.status, status, `${JSON.stringify(fields).slice(0, 80)} → ${r.status} ${JSON.stringify(r.body)}`);
    assert.match(r.body.error, message);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM incidents').get().n, before, 'nothing was saved');
});

test('five reports an hour per address; refused forms do not count', async () => {
  // Two reports so far in this file (the refused ones above did not count)
  for (let i = 0; i < 3; i++) {
    const ok = await report({ location_text: `Corridor ${i}` });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
  }
  const sixth = await report({ location_text: 'Corridor 6' });
  assert.equal(sixth.status, 429);
  assert.match(sixth.body.error, /Too many reports/);
});

test('the landing page has the full form and no sample hero cards', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  for (const id of ['prLocType', 'prLocation', 'prFloorPicker', 'prCampusLoc', 'prOffCampusMap', 'prPlaceText',
                    'prSchoolConn', 'prDescription', 'prPartyText', 'prPartyList']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  assert.doesNotMatch(html, /hero-card|Corridor B|Emergency Alert/);
  // CSP: no inline styles or scripts on the page
  assert.doesNotMatch(html, /\sstyle="/);
  assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)[^>]*>/);
});
