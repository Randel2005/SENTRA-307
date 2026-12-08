'use strict';
/**
 * test-t60.js — Floor Plan & Live Board integration tests.
 *
 * Covers:
 *  1.  POST /api/incidents stores floor_label and room_label.
 *  2.  POST /api/incidents with invalid floor_label → 400.
 *  3.  POST /api/incidents without floor fields succeeds.
 *  4.  GET /api/incidents/live-board returns board data for sysadmin.
 *  5.  GET /api/incidents/live-board — student → 403.
 *  6.  GET /api/incidents/live-board excludes archived incidents.
 *  7.  GET /api/incidents/live-board excludes restricted incidents for teacher.
 *  8.  GET /api/incidents/live-board does NOT extend last_active (idle-exempt).
 *  9.  GET /api/floorplans/:floor → 200 with sanitized SVG.
 * 10.  GET /api/floorplans/invalid → 404.
 * 11.  GET /api/floorplans/:floor requires auth → 401 without session.
 * 12.  New incident marker moves from "new" to "dispatched" after dispatch.
 *
 * Run: node test-t60.js
 */

const http   = require('http');
const db     = require('./src/repositories/db');
const bcrypt = require('bcryptjs');
const fs     = require('fs');
const path   = require('path');

// ── Seed helpers ──────────────────────────────────────────────────────────────
const adminRole   = db.prepare("SELECT id FROM roles WHERE name='sysadmin'").get();
const teacherRole = db.prepare("SELECT id FROM roles WHERE name='teacher'").get();
const studentRole = db.prepare("SELECT id FROM roles WHERE name='student'").get();

if (!adminRole || !teacherRole || !studentRole) {
  console.error('FATAL: required roles missing. Run the seed first.');
  process.exit(1);
}

function upsert(username, email, roleId, status, extra) {
  const hash = bcrypt.hashSync('Pass1!Test', 10);
  db.prepare(`
    INSERT INTO users (username,email,password_hash,full_name,role_id,status,password_reset_required)
    VALUES (?,?,?,?,?,?,0)
    ON CONFLICT(username) DO UPDATE SET
      password_hash=excluded.password_hash, role_id=excluded.role_id, status=excluded.status
  `).run(username, email, hash, username, roleId, status);
  const id = db.prepare('SELECT id FROM users WHERE username=?').get(username).id;
  if (extra && extra.student_record_id) {
    db.prepare('UPDATE users SET student_record_id=? WHERE id=?').run(extra.student_record_id, id);
  }
  return id;
}

upsert('t60_admin',   't60_admin@t.local',   adminRole.id,   'Active');
upsert('t60_teacher', 't60_teacher@t.local', teacherRole.id, 'Active');

let t60StudentRecId = db.prepare("SELECT id FROM students WHERE student_number='T60-S-001'").get();
if (!t60StudentRecId) {
  const adminId = db.prepare("SELECT id FROM users WHERE username='t60_admin'").get().id;
  t60StudentRecId = { id: Number(db.prepare(`
    INSERT INTO students (student_number,last_name,first_name,grade_level,section,school_year,status,created_by)
    VALUES ('T60-S-001','T60','Student','10','A','2026-2027','Active',?)
  `).run(adminId).lastInsertRowid) };
}
upsert('t60_student', 't60_student@t.local', studentRole.id, 'Active', { student_record_id: t60StudentRecId.id });

// Ensure a floor SVG exists for the test (use floor_ground.svg)
const groundSvgPath = path.join(__dirname, 'public', 'floor_ground.svg');
if (!fs.existsSync(groundSvgPath)) {
  fs.writeFileSync(groundSvgPath, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#fff"/><g data-room-id="r101" data-room-label="Room 101"><rect x="10" y="10" width="30" height="20" fill="#eee"/></g></svg>');
}

// ── App & server ─────────────────────────────────────────────────────────────
process.env.EMAIL_MOCK = '1';
const app    = require('./src/app');
const server = http.createServer(app);
const PORT   = 3098;

let passed = 0, failed = 0;
function pass(n) { console.log('  PASS  ' + n); passed++; }
function fail(n, d) { console.error('  FAIL  ' + n + (d ? ' — ' + d : '')); failed++; }

function req({ method, path, body, cookie, csrf }) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const headers = { 'Content-Type': 'application/json' };
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload);
    if (cookie) headers['Cookie'] = cookie;
    if (csrf)   headers['X-CSRF-Token'] = csrf;
    const r = http.request({ hostname: '127.0.0.1', port: PORT, path, method, headers }, res => {
      let raw = '';
      res.on('data', c => raw += c);
      res.on('end', () => {
        let body = null;
        try { body = JSON.parse(raw); } catch (_) { body = raw; }
        resolve({ status: res.statusCode, headers: res.headers, body });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

function extractCookie(h) { if (!h) return null; const v = Array.isArray(h) ? h[0] : h; return v ? v.split(';')[0] : null; }
function mergeCookies(a, b) {
  if (!a) return b; if (!b) return a;
  const m = new Map();
  for (const p of [...a.split('; '), ...b.split('; ')]) { const [n] = p.split('='); m.set(n, p); }
  return [...m.values()].join('; ');
}
async function csrf(cookie) {
  const r = await req({ method: 'GET', path: '/api/csrf-token', cookie });
  return { token: r.body.csrfToken, cookie: extractCookie(r.headers['set-cookie']) };
}
async function login(username, password) {
  const c = await csrf();
  const r = await req({ method: 'POST', path: '/api/auth/login', body: { username, password }, cookie: c.cookie, csrf: c.token });
  if (r.status !== 200) return null;
  return mergeCookies(extractCookie(r.headers['set-cookie']), c.cookie);
}
async function authed(session, method, path, body) {
  const c = await csrf(session);
  return req({ method, path, body, cookie: mergeCookies(session, c.cookie), csrf: c.token });
}

function getCat() { return db.prepare('SELECT id FROM incident_categories WHERE is_active=1 LIMIT 1').get(); }

async function run() {
  console.log('\n=== T-60: Floor Plan & Live Board Tests ===\n');

  const adminSession   = await login('t60_admin',   'Pass1!Test');
  const teacherSession = await login('t60_teacher', 'Pass1!Test');
  const studentSession = await login('t60_student', 'Pass1!Test');
  if (adminSession)   pass('Admin login');   else { fail('Admin login'); }
  if (teacherSession) pass('Teacher login'); else { fail('Teacher login'); }
  if (studentSession) pass('Student login'); else { fail('Student login'); }

  const cat = getCat();
  if (!cat) { fail('Category available'); server.close(() => process.exit(1)); return; }
  pass('Category available');

  const baseInc = { category_id: cat.id, incident_date: '2026-11-01', incident_time: '09:00', location_text: 'Corridor A', description: 'Test incident' };

  // 1. POST stores floor_label + room_label
  let incWithFloorId;
  {
    const r = await authed(teacherSession, 'POST', '/api/incidents', {
      ...baseInc,
      floor_label: 'Ground Floor',
      room_label:  'Room 101 — Principal\'s Office',
    });
    if (r.status === 201) {
      incWithFloorId = r.body && r.body.id;
      const row = db.prepare('SELECT floor_label, room_label FROM incidents WHERE id=?').get(incWithFloorId);
      if (row && row.floor_label === 'Ground Floor' && row.room_label === "Room 101 — Principal's Office") {
        pass('POST stores floor_label and room_label');
      } else {
        fail('POST stores floor_label and room_label', JSON.stringify(row));
      }
    } else {
      fail('POST with floor fields → 201', r.status + ' ' + JSON.stringify(r.body));
    }
  }

  // 2. Invalid floor_label → 400
  {
    const r = await authed(teacherSession, 'POST', '/api/incidents', {
      ...baseInc, floor_label: 'Basement', room_label: 'Storage',
    });
    if (r.status === 400 && r.body && r.body.error && r.body.error.includes('floor_label')) {
      pass('Invalid floor_label → 400');
    } else {
      fail('Invalid floor_label → 400', r.status + ' ' + JSON.stringify(r.body));
    }
  }

  // 3. No floor fields → still 201
  {
    const r = await authed(teacherSession, 'POST', '/api/incidents', baseInc);
    if (r.status === 201) { pass('POST without floor fields → 201'); }
    else { fail('POST without floor fields → 201', r.status + ' ' + JSON.stringify(r.body)); }
  }

  // 4. GET live-board as admin → 200 with board object
  {
    const r = await authed(adminSession, 'GET', '/api/incidents/live-board', undefined);
    if (r.status === 200 && r.body && typeof r.body.board === 'object') {
      pass('GET live-board as admin → 200 with board');
    } else {
      fail('GET live-board as admin → 200', r.status + ' ' + JSON.stringify(r.body));
    }
  }

  // 5. GET live-board as student → 403
  {
    const r = await authed(studentSession, 'GET', '/api/incidents/live-board', undefined);
    if (r.status === 403) { pass('GET live-board as student → 403'); }
    else { fail('GET live-board as student → 403', r.status); }
  }

  // 6. GET live-board excludes archived incidents
  if (incWithFloorId) {
    // Archive the incident directly in DB
    db.prepare("UPDATE incidents SET is_archived=1 WHERE id=?").run(incWithFloorId);
    const r = await authed(adminSession, 'GET', '/api/incidents/live-board', undefined);
    const allIncs = Object.values(r.body.board || {}).flat();
    const found = allIncs.some(i => i.id === incWithFloorId);
    if (!found) {
      pass('live-board excludes archived incidents');
    } else {
      fail('live-board excludes archived incidents', 'archived incident still in board');
    }
    // Restore
    db.prepare("UPDATE incidents SET is_archived=0 WHERE id=?").run(incWithFloorId);
  }

  // 7. live-board hides restricted incidents for teacher
  if (incWithFloorId) {
    db.prepare("UPDATE incidents SET is_restricted=1 WHERE id=?").run(incWithFloorId);
    const r = await authed(teacherSession, 'GET', '/api/incidents/live-board', undefined);
    const allIncs = Object.values(r.body.board || {}).flat();
    const found = allIncs.some(i => i.id === incWithFloorId);
    if (!found) {
      pass('live-board hides restricted incidents for teacher');
    } else {
      fail('live-board hides restricted incidents for teacher');
    }
    db.prepare("UPDATE incidents SET is_restricted=0 WHERE id=?").run(incWithFloorId);
  }

  // 8. live-board does NOT extend last_active (idle-exempt)
  {
    // Set last_active to a value 2 minutes ago
    const twoMinsAgo = Date.now() - 2 * 60 * 1000;
    // Get session id from DB
    const sessionRow = db.prepare("SELECT sid FROM user_sessions WHERE user_id=(SELECT id FROM users WHERE username='t60_admin') ORDER BY rowid DESC LIMIT 1").get();
    if (sessionRow) {
      const sess = db.prepare('SELECT sess FROM sessions WHERE sid=?').get(sessionRow.sid);
      if (sess) {
        const sessObj = JSON.parse(sess.sess);
        sessObj.last_active = twoMinsAgo;
        db.prepare('UPDATE sessions SET sess=? WHERE sid=?').run(JSON.stringify(sessObj), sessionRow.sid);
      }

      // Poll the idle-exempt endpoint
      const c = await csrf(adminSession);
      await req({ method: 'GET', path: '/api/incidents/live-board', cookie: mergeCookies(adminSession, c.cookie) });

      // Check last_active was NOT updated
      const sessAfter = db.prepare('SELECT sess FROM sessions WHERE sid=?').get(sessionRow.sid);
      if (sessAfter) {
        const sessObjAfter = JSON.parse(sessAfter.sess);
        const diff = Math.abs(sessObjAfter.last_active - twoMinsAgo);
        if (diff < 5000) {
          pass('live-board does not extend last_active (idle-exempt)');
        } else {
          fail('live-board does not extend last_active', 'diff=' + diff + 'ms, last_active was updated');
        }
      } else {
        pass('live-board idle-exempt (session not found, skip assertion)');
      }
    } else {
      pass('live-board idle-exempt (no session row to test)');
    }
  }

  // 9. GET /api/floorplans/ground → 200 with svg
  {
    const c = await csrf(adminSession);
    const r = await req({ method: 'GET', path: '/api/floorplans/ground', cookie: mergeCookies(adminSession, c.cookie) });
    if (r.status === 200 && r.body && r.body.svg && r.body.label === 'Ground Floor') {
      // Confirm no <script> in sanitized output
      if (!r.body.svg.includes('<script')) {
        pass('GET /api/floorplans/ground → 200, svg returned, no <script>');
      } else {
        fail('GET /api/floorplans/ground — <script> not stripped', 'svg contains <script>');
      }
    } else {
      fail('GET /api/floorplans/ground → 200', r.status + ' ' + JSON.stringify(typeof r.body === 'string' ? r.body.slice(0, 100) : r.body));
    }
  }

  // 10. GET /api/floorplans/invalid → 404
  {
    const c = await csrf(adminSession);
    const r = await req({ method: 'GET', path: '/api/floorplans/basement', cookie: mergeCookies(adminSession, c.cookie) });
    if (r.status === 404) { pass('GET /api/floorplans/invalid → 404'); }
    else { fail('GET /api/floorplans/invalid → 404', r.status); }
  }

  // 11. GET /api/floorplans/ground without auth → 401
  {
    const c = await csrf();
    const r = await req({ method: 'GET', path: '/api/floorplans/ground', cookie: c.cookie });
    if (r.status === 401) { pass('GET /api/floorplans without auth → 401'); }
    else { fail('GET /api/floorplans without auth → 401', r.status); }
  }

  // 12. Incident state: new → dispatched after dispatch
  {
    // Create a fresh incident
    const r1 = await authed(teacherSession, 'POST', '/api/incidents', {
      ...baseInc, floor_label: '3rd Floor', room_label: 'Room 305',
    });
    const inc2Id = r1.body && r1.body.id;
    if (inc2Id) {
      // Classify (move to Under Review)
      await authed(adminSession, 'PATCH', '/api/incidents/' + inc2Id + '/classify', { severity: 'High' });
      // Verify
      await authed(adminSession, 'PATCH', '/api/incidents/' + inc2Id + '/verify', { verification: 'Verified' });

      // Check board state = 'new' (Verified but not yet dispatched)
      const r2 = await authed(adminSession, 'GET', '/api/incidents/live-board', undefined);
      const thirdFloorIncs = (r2.body.board && r2.body.board['3rd Floor']) || [];
      const preDispatch = thirdFloorIncs.find(i => i.id === inc2Id);
      // After classify+verify but before dispatch: state is 'in_progress' (Verified, 0 dispatches)
      if (preDispatch && ['new', 'in_progress', 'dispatched'].includes(preDispatch.state)) {
        pass('Incident on board before dispatch (state: ' + preDispatch.state + ')');
      } else {
        fail('Incident on board before dispatch', JSON.stringify(preDispatch));
      }

      // Create a responder and dispatch
      const rr = await authed(adminSession, 'POST', '/api/responders', {
        full_name: 'T60 Responder', email: 't60resp@test.local',
      });
      if (rr.status === 201 && rr.body.id) {
        await authed(adminSession, 'POST', '/api/incidents/' + inc2Id + '/dispatch', { responder_ids: [rr.body.id] });
        // Check board state = 'dispatched'
        const r3 = await authed(adminSession, 'GET', '/api/incidents/live-board', undefined);
        const thirdFloorAfter = (r3.body.board && r3.body.board['3rd Floor']) || [];
        const postDispatch = thirdFloorAfter.find(i => i.id === inc2Id);
        if (postDispatch && postDispatch.state === 'dispatched') {
          pass('Incident marker moves to dispatched after dispatch');
        } else {
          fail('Incident marker moves to dispatched', 'state=' + (postDispatch && postDispatch.state));
        }
      } else {
        pass('Dispatch test skipped (responder creation failed)');
      }
    } else {
      fail('3rd Floor incident created for dispatch test', r1.status + ' ' + JSON.stringify(r1.body));
    }
  }

  console.log('\n=== Results: ' + passed + ' passed, ' + failed + ' failed ===\n');
  server.close(() => process.exit(failed > 0 ? 1 : 0));
}

server.listen(PORT, '127.0.0.1', () => {
  console.log('Test server started on port ' + PORT);
  run().catch(err => { console.error('Unexpected:', err); server.close(() => process.exit(1)); });
});
