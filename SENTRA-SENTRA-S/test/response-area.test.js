'use strict';

// Off-campus response area (src/utils/response-area.js, GET /api/response-area)
// and the pin on off-campus incidents (migration 009).

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { db, ROOT, makeUser, startServer } = require('./helpers');
const path = require('path');
const ra = require(path.join(ROOT, 'src', 'utils', 'response-area'));

// Landmarks (OpenStreetMap coordinates) and where they fall against the boundary.
const SCC_MAIN   = [10.2446653, 123.7943222];  // St. Cecilia's College - Cebu, main building
const SCC_ANNEX  = [10.2427825, 123.7948219];  // Annex / BSBA building
const CABALLERO  = [10.2437546, 123.7954481];  // Caballero Street, just east of the line
const GAISANO    = [10.2440599, 123.7929485];  // Gaisano Grand Mall Minglanilla
const CEBU_CITY  = [10.2930000, 123.9020000];

let srv, admin, reporter;

before(async () => {
  srv = await startServer();
  admin = await srv.login(makeUser('sysadmin', 'Area Admin'));
  reporter = await srv.login(makeUser('teacher', 'Area Reporter'));
});

after(() => srv && srv.close());

test('classify: school buildings are inside, nearby street is near, the mall and Cebu City are outside', () => {
  assert.deepEqual(ra.classify(...SCC_MAIN), { zone: 'inside', distance_m: 0 });
  assert.deepEqual(ra.classify(...SCC_ANNEX), { zone: 'inside', distance_m: 0 });

  const near = ra.classify(...CABALLERO);
  assert.equal(near.zone, 'near');
  assert.ok(near.distance_m > 0 && near.distance_m <= ra.NEAR_METERS);

  const mall = ra.classify(...GAISANO);
  assert.equal(mall.zone, 'outside');
  assert.ok(mall.distance_m > ra.NEAR_METERS);

  assert.equal(ra.classify(...CEBU_CITY).zone, 'outside');
});

test('every boundary vertex is on the line (distance 0) and the polygon is closed and sane', () => {
  assert.ok(ra.POLYGON.length >= 3);
  for (const [lat, lng] of ra.POLYGON) {
    assert.ok(ra.distanceToBoundary(lat, lng) < 0.01);
  }
});

test('parsePoint accepts numbers and numeric strings, rejects junk and out-of-range values', () => {
  assert.deepEqual(ra.parsePoint('10.2446653', 123.7943222), { lat: 10.2446653, lng: 123.7943222 });
  for (const [lat, lng] of [['abc', 1], [1, ''], [null, 1], [91, 0], [0, 181], [NaN, 0], [Infinity, 0]]) {
    assert.throws(() => ra.parsePoint(lat, lng), /latitude and longitude/);
  }
});

test('GET /api/response-area returns the boundary to signed-in users only', async () => {
  const r = await srv.call(reporter, 'GET', '/api/response-area');
  assert.equal(r.status, 200);
  assert.equal(r.body.near_meters, ra.NEAR_METERS);
  assert.equal(r.body.polygon.length, ra.POLYGON.length);
  assert.equal(r.body.center.length, 2);

  const anon = await srv.call(null, 'GET', '/api/response-area');
  assert.equal(anon.status, 401);
});

function offCampusBody(extra) {
  const cat = db.prepare('SELECT id FROM incident_categories WHERE is_active = 1 ORDER BY id LIMIT 1').get();
  const date = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  return Object.assign({
    category_id: cat.id, incident_date: date, incident_time: '10:00',
    location_text: 'Off campus (fake test data)', description: 'Off-campus test incident (fake test data)',
    location_type: 'Off Campus', place_text: 'Test street (fake)',
  }, extra);
}
const row = id => db.prepare(
  'SELECT off_campus_lat, off_campus_lng, off_campus_zone, off_campus_distance_m, floor_label, room_label FROM incidents WHERE id = ?'
).get(id);

test('an off-campus pin is stored with the zone the server works out', async () => {
  const inside = await srv.call(reporter, 'POST', '/api/incidents',
    offCampusBody({ off_campus_lat: SCC_ANNEX[0], off_campus_lng: SCC_ANNEX[1] }));
  assert.equal(inside.status, 201);
  assert.deepEqual(row(inside.body.id), {
    off_campus_lat: SCC_ANNEX[0], off_campus_lng: SCC_ANNEX[1],
    off_campus_zone: 'inside', off_campus_distance_m: 0, floor_label: null, room_label: null,
  });

  const outside = await srv.call(reporter, 'POST', '/api/incidents',
    offCampusBody({ off_campus_lat: String(GAISANO[0]), off_campus_lng: String(GAISANO[1]) }));
  assert.equal(outside.status, 201);
  const o = row(outside.body.id);
  assert.equal(o.off_campus_zone, 'outside');
  assert.ok(o.off_campus_distance_m > ra.NEAR_METERS);

  // The detail endpoint returns the pin and zone to staff
  const detail = await srv.call(admin, 'GET', `/api/incidents/${outside.body.id}`);
  assert.equal(detail.status, 200);
  const inc = detail.body.incident || detail.body;
  assert.equal(inc.off_campus_zone, 'outside');
});

test('the new-incident notification says when the pin is outside the response area', async () => {
  const r = await srv.call(reporter, 'POST', '/api/incidents',
    offCampusBody({ place_text: 'Mall entrance (fake)', off_campus_lat: GAISANO[0], off_campus_lng: GAISANO[1] }));
  assert.equal(r.status, 201);
  const ref = db.prepare('SELECT reference_number FROM incidents WHERE id = ?').get(r.body.id).reference_number;
  const note = db.prepare('SELECT message FROM notifications WHERE title LIKE ? ORDER BY id DESC LIMIT 1').get(`%${ref}%`);
  assert.ok(note, 'notification written');
  assert.match(note.message, /Off Campus: Mall entrance \(fake\) \(OUTSIDE response area, \d+ m away\)/);
});

test('no pin is fine; half a pin or a bad pin is rejected', async () => {
  const none = await srv.call(reporter, 'POST', '/api/incidents', offCampusBody({}));
  assert.equal(none.status, 201);
  assert.equal(row(none.body.id).off_campus_zone, null);

  const half = await srv.call(reporter, 'POST', '/api/incidents', offCampusBody({ off_campus_lat: SCC_MAIN[0] }));
  assert.equal(half.status, 400);
  assert.match(half.body.error, /together/);

  const bad = await srv.call(reporter, 'POST', '/api/incidents', offCampusBody({ off_campus_lat: 'north', off_campus_lng: 123.79 }));
  assert.equal(bad.status, 400);

  const far = await srv.call(reporter, 'POST', '/api/incidents', offCampusBody({ off_campus_lat: 95, off_campus_lng: 123.79 }));
  assert.equal(far.status, 400);
});

test('on-campus incidents ignore a pin; off-campus incidents ignore floor-plan labels', async () => {
  const onCampus = await srv.call(reporter, 'POST', '/api/incidents', offCampusBody({
    location_type: 'On Campus', place_text: null, off_campus_lat: SCC_MAIN[0], off_campus_lng: SCC_MAIN[1],
    floor_label: '2nd Floor', room_label: 'Room 201',
  }));
  assert.equal(onCampus.status, 201);
  const a = row(onCampus.body.id);
  assert.equal(a.off_campus_lat, null);
  assert.equal(a.off_campus_zone, null);
  assert.equal(a.floor_label, '2nd Floor');

  const offCampus = await srv.call(reporter, 'POST', '/api/incidents', offCampusBody({ floor_label: '2nd Floor', room_label: 'Room 201' }));
  assert.equal(offCampus.status, 201);
  const b = row(offCampus.body.id);
  assert.equal(b.floor_label, null);
  assert.equal(b.room_label, null);
});
