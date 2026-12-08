'use strict';

// Notification links open pages, not raw API data: incident notifications link
// to /incidents/:id, which sends the reader to their own dashboard with the
// incident open (src/routes/page-links.routes.js, migration 010).

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { db, ROOT, makeUser, startServer } = require('./helpers');
const notificationSvc = require(path.join(ROOT, 'src', 'services', 'notification.service'));

let srv, admin, teacher;

before(async () => {
  srv = await startServer();
  admin = await srv.login(makeUser('sysadmin', 'Links Admin'));
  teacher = await srv.login(makeUser('teacher', 'Links Teacher'));
});

after(() => srv && srv.close());

async function newIncident(session) {
  const cat = db.prepare('SELECT id FROM incident_categories WHERE is_active = 1 ORDER BY id LIMIT 1').get();
  const date = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const r = await srv.call(session, 'POST', '/api/incidents', {
    category_id: cat.id, incident_date: date, incident_time: '08:00',
    location_text: 'Hallway (fake test data)', description: 'Notification link test (fake test data)',
  });
  assert.equal(r.status, 201);
  return r.body.id;
}

/** GET without following redirects; returns { status, location }. */
async function open(session, urlPath) {
  const res = await fetch(srv.base + urlPath, { redirect: 'manual', headers: session ? { cookie: session.cookie } : {} });
  return { status: res.status, location: res.headers.get('location') };
}

test('a new-incident notification links to the incident page, not the API', async () => {
  const id = await newIncident(teacher);
  const ref = db.prepare('SELECT reference_number FROM incidents WHERE id = ?').get(id).reference_number;
  const links = db.prepare('SELECT DISTINCT link FROM notifications WHERE title = ?').all(`New Incident: ${ref}`).map(r => r.link);
  assert.deepEqual(links, [`/incidents/${id}`]);
  assert.equal(notificationSvc.incidentLink(id), `/incidents/${id}`);
});

test('/incidents/:id opens the incident on the reader\'s own dashboard', async () => {
  const id = await newIncident(teacher);
  assert.deepEqual(await open(admin, `/incidents/${id}`), { status: 302, location: `/dashboard-admin.html#incident=${id}` });
  assert.deepEqual(await open(teacher, `/incidents/${id}`), { status: 302, location: `/dashboard-teacher.html#incident=${id}` });
  assert.deepEqual(await open(null, `/incidents/${id}`), { status: 302, location: '/login.html' });
  assert.equal((await open(admin, '/incidents/abc')).status, 404);
});

test('migration 010 rewrites stored /api/incidents/<id> links and nothing else', () => {
  const user = makeUser('teacher', 'Links Old Notifications');
  const insert = db.prepare(`INSERT INTO notifications (user_id, type, title, message, link)
                             VALUES (?, 'System Notice', 'Old link (fake)', 'Old link test (fake)', ?)`);
  const ids = ['/api/incidents/77', '/api/incidents/77/timeline', '/somewhere.html', null]
    .map(link => insert.run(user.id, link).lastInsertRowid);

  db.exec(fs.readFileSync(path.join(ROOT, 'db', 'migrations', '010_notification_incident_links.sql'), 'utf8'));

  const after = ids.map(id => db.prepare('SELECT link FROM notifications WHERE id = ?').get(id).link);
  assert.deepEqual(after, ['/incidents/77', '/api/incidents/77/timeline', '/somewhere.html', null]);
  assert.ok(db.prepare("SELECT 1 FROM schema_migrations WHERE filename = '010_notification_incident_links.sql'").get());
});

test('no server code links a notification to /api/incidents', () => {
  const offenders = [];
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith('.js') && /link\s*:\s*`\/api\/incidents\//.test(fs.readFileSync(p, 'utf8'))) offenders.push(p);
    }
  };
  walk(path.join(ROOT, 'src'));
  assert.deepEqual(offenders, []);
});
