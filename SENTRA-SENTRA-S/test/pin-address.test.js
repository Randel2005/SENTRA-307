'use strict';

// Address filled in from the Off Campus map pin (src/utils/pin-address.js,
// GET /api/response-area/place, and the blank-address fallback on POST /api/incidents).

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { db, ROOT, makeUser, startServer } = require('./helpers');
const { describePoint, MAX_ADDRESS } = require(path.join(ROOT, 'src', 'utils', 'pin-address'));
const DATA = require(path.join(ROOT, 'src', 'utils', 'area-places.json'));
const ra = require(path.join(ROOT, 'src', 'utils', 'response-area'));

// Points around St. Cecilia's College – Cebu (OpenStreetMap coordinates)
const GIMENEZ    = [10.2440016, 123.7943764];  // Gimenez Street, beside the school
const CABALLERO  = [10.2437546, 123.7954481];  // Caballero Street, just east of the line
const GAISANO    = [10.2441620, 123.7928586];  // inside Gaisano Grand Mall Minglanilla
const HWY_CORNER = [10.2453128, 123.7951659];  // National Highway at Osmeña Street (7-Eleven)
const CEBU_CITY  = [10.3157000, 123.8854000];

let srv, reporter;

before(async () => {
  srv = await startServer();
  reporter = await srv.login(makeUser('teacher', 'Pin Address Reporter'));
});

after(() => srv && srv.close());

test('describePoint names the street and a landmark near the pin', () => {
  const a = describePoint(...GIMENEZ);
  assert.match(a.address, /^Gimenez Street, (near|about \d+ m [a-z-]+ of) .+, Minglanilla$/);
  assert.equal(a.street, 'Gimenez Street');
  assert.ok(a.landmark);

  const b = describePoint(...CABALLERO);
  assert.match(b.address, /^Caballero Street, .*Cecilia's College/);
});

test('describePoint: inside a mapped place, at a street corner, and far from the school', () => {
  assert.match(describePoint(...GAISANO).address, /^At Gaisano Grand Mall Minglanilla, Natalio Bacalso Avenue \(National Highway\)$/);
  assert.match(describePoint(...HWY_CORNER).address, /^Corner of (Natalio Bacalso Avenue \(National Highway\) and Osmeña Street|Osmeña Street and Natalio Bacalso Avenue \(National Highway\)), /);

  const far = describePoint(...CEBU_CITY);
  assert.match(far.address, /^About \d+\.\d km north-east of St\. Cecilia's College – Cebu$/);
  assert.equal(far.street, null);
  assert.equal(far.landmark, null);
});

test('describePoint gives a short, non-empty address everywhere around the school', () => {
  const [[minLat, minLng], [maxLat, maxLng]] = DATA.bounds;
  for (let lat = minLat - 0.002; lat <= maxLat + 0.002; lat += 0.0005) {
    for (let lng = minLng - 0.002; lng <= maxLng + 0.002; lng += 0.0005) {
      const { address } = describePoint(lat, lng);
      assert.ok(address && address.length <= MAX_ADDRESS, `${lat},${lng}: ${address}`);
    }
  }
  assert.match(DATA.source, /OpenStreetMap/);
  assert.equal(ra.classify(...DATA.school.point).zone, 'inside');
});

test('GET /api/response-area/place returns the address and zone of a pin', async () => {
  const r = await srv.call(reporter, 'GET', `/api/response-area/place?lat=${CABALLERO[0]}&lng=${CABALLERO[1]}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.address, describePoint(...CABALLERO).address);
  assert.equal(r.body.zone, 'near');
  assert.ok(r.body.distance_m > 0);

  const bad = await srv.call(reporter, 'GET', '/api/response-area/place?lat=north&lng=123.79');
  assert.equal(bad.status, 400);
  const missing = await srv.call(reporter, 'GET', '/api/response-area/place');
  assert.equal(missing.status, 400);

  const anon = await srv.call(null, 'GET', `/api/response-area/place?lat=${CABALLERO[0]}&lng=${CABALLERO[1]}`);
  assert.equal(anon.status, 401);
});

function offCampusBody(extra) {
  const cat = db.prepare('SELECT id FROM incident_categories WHERE is_active = 1 ORDER BY id LIMIT 1').get();
  const date = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  return Object.assign({
    category_id: cat.id, incident_date: date, incident_time: '10:00',
    description: 'Off-campus pin address test (fake test data)', location_type: 'Off Campus',
  }, extra);
}
const placeOf = id => db.prepare('SELECT place_text, location_text FROM incidents WHERE id = ?').get(id);

test('an off-campus report with a pin needs no typed address', async () => {
  const r = await srv.call(reporter, 'POST', '/api/incidents',
    offCampusBody({ off_campus_lat: GIMENEZ[0], off_campus_lng: GIMENEZ[1] }));
  assert.equal(r.status, 201);
  const expected = describePoint(...GIMENEZ).address;
  assert.deepEqual(placeOf(r.body.id), { place_text: expected, location_text: expected });

  // A typed address is kept as it is, and is the location off campus (the
  // form's Location Description is for On Campus only, so any sent is ignored)
  const typed = await srv.call(reporter, 'POST', '/api/incidents', offCampusBody({
    place_text: 'Behind the bakery (fake)', location_text: 'Ground Floor — Room 108 (left over, fake)',
    off_campus_lat: GIMENEZ[0], off_campus_lng: GIMENEZ[1],
  }));
  assert.equal(typed.status, 201);
  assert.deepEqual(placeOf(typed.body.id), { place_text: 'Behind the bakery (fake)', location_text: 'Behind the bakery (fake)' });

  // No pin and no address: still refused
  const neither = await srv.call(reporter, 'POST', '/api/incidents', offCampusBody({}));
  assert.equal(neither.status, 400);

  // On campus, the location description is still required
  const onCampus = await srv.call(reporter, 'POST', '/api/incidents', offCampusBody({ location_type: 'On Campus' }));
  assert.equal(onCampus.status, 400);
});
