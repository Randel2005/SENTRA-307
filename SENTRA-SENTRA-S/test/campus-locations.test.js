'use strict';

// Campus locations: floor_label on create, update and list
// (src/routes/campus-location.routes.js, migration 008).

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { db, makeUser, startServer } = require('./helpers');

let srv;
let admin;
let teacher;

before(async () => {
  srv = await startServer();
  admin = await srv.login(makeUser('sysadmin', 'Floor Admin'));
  teacher = await srv.login(makeUser('teacher', 'Floor Teacher'));
});

after(() => srv && srv.close());

let seq = 0;
const uniqueName = label => `Test ${label} ${process.pid}-${++seq} (fake)`;

test('campus_locations has floor_label and migration 008 is recorded', () => {
  const cols = db.prepare('PRAGMA table_info(campus_locations)').all().map(c => c.name);
  assert.ok(cols.includes('floor_label'));
  assert.ok(db.prepare("SELECT 1 FROM schema_migrations WHERE filename = '008_campus_location_floor.sql'").get());
});

test('POST stores floor_label (trimmed); missing or blank becomes null', async () => {
  const withFloor = await srv.call(admin, 'POST', '/api/campus-locations',
    { name: uniqueName('Room'), floor_label: '  3rd Floor  ' });
  assert.equal(withFloor.status, 201);
  assert.equal(withFloor.body.floor_label, '3rd Floor');

  const noFloor = await srv.call(admin, 'POST', '/api/campus-locations', { name: uniqueName('Hall') });
  assert.equal(noFloor.status, 201);
  assert.equal(noFloor.body.floor_label, null);

  const blank = await srv.call(admin, 'POST', '/api/campus-locations', { name: uniqueName('Yard'), floor_label: '   ' });
  assert.equal(blank.status, 201);
  assert.equal(blank.body.floor_label, null);
});

test('POST rejects a non-string or over-long floor_label', async () => {
  const name = uniqueName('Bad');
  const tooLong = await srv.call(admin, 'POST', '/api/campus-locations', { name, floor_label: 'x'.repeat(51) });
  assert.equal(tooLong.status, 400);
  assert.match(tooLong.body.error, /floor_label/);

  const notString = await srv.call(admin, 'POST', '/api/campus-locations', { name, floor_label: 3 });
  assert.equal(notString.status, 400);

  assert.equal(db.prepare('SELECT COUNT(*) n FROM campus_locations WHERE name = ?').get(name).n, 0);
});

test('PATCH changes and clears floor_label; a bad value leaves it unchanged', async () => {
  const created = await srv.call(admin, 'POST', '/api/campus-locations',
    { name: uniqueName('Lab'), floor_label: 'Ground Floor' });
  assert.equal(created.status, 201);
  const id = created.body.id;

  const moved = await srv.call(admin, 'PATCH', `/api/campus-locations/${id}`, { floor_label: '5th Floor' });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.floor_label, '5th Floor');

  const bad = await srv.call(admin, 'PATCH', `/api/campus-locations/${id}`, { floor_label: 'y'.repeat(51) });
  assert.equal(bad.status, 400);
  assert.equal(db.prepare('SELECT floor_label FROM campus_locations WHERE id = ?').get(id).floor_label, '5th Floor');

  // Other fields can change without touching floor_label
  const renamed = await srv.call(admin, 'PATCH', `/api/campus-locations/${id}`, { description: 'fake description' });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.floor_label, '5th Floor');

  const cleared = await srv.call(admin, 'PATCH', `/api/campus-locations/${id}`, { floor_label: null });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.floor_label, null);
});

test('PATCH audit log records old and new floor_label', async () => {
  const created = await srv.call(admin, 'POST', '/api/campus-locations',
    { name: uniqueName('Office'), floor_label: '2nd Floor' });
  const id = created.body.id;
  await srv.call(admin, 'PATCH', `/api/campus-locations/${id}`, { floor_label: '4th Floor' });

  const row = db.prepare(`
    SELECT old_values, new_values FROM audit_logs
    WHERE action_type = 'CAMPUS_LOCATION_UPDATED' AND target_id = ?
    ORDER BY id DESC LIMIT 1`).get(id);
  assert.ok(row, 'audit row written');
  assert.equal(JSON.parse(row.old_values).floor_label, '2nd Floor');
  assert.equal(JSON.parse(row.new_values).floor_label, '4th Floor');
});

test('GET lists floor_label for every role, including active_only', async () => {
  const name = uniqueName('Library');
  const created = await srv.call(admin, 'POST', '/api/campus-locations', { name, floor_label: '6th Floor' });
  assert.equal(created.status, 201);

  for (const session of [admin, teacher]) {
    for (const url of ['/api/campus-locations', '/api/campus-locations?active_only=true']) {
      const list = await srv.call(session, 'GET', url);
      assert.equal(list.status, 200);
      const row = list.body.data.find(r => r.name === name);
      assert.ok(row, `${url} includes the new location`);
      assert.equal(row.floor_label, '6th Floor');
      assert.ok(list.body.data.every(r => 'floor_label' in r), `${url}: every row has floor_label`);
    }
  }
});

test('only a role with manage_incident_categories can set floor_label', async () => {
  const r = await srv.call(teacher, 'POST', '/api/campus-locations', { name: uniqueName('Nope'), floor_label: '2nd Floor' });
  assert.equal(r.status, 403);
});
