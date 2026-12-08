'use strict';

/**
 * test-t10c.js — Account & role rule tests (new requirements).
 *
 * Covers:
 *  1. Signup always creates a Pending Student regardless of any role in the body.
 *  2. Signup request that sends role/role_id/sysadmin is ignored — stored as student.
 *  3. Non-admin cannot call POST /api/users/admin-create → 403.
 *  4. Admin can create a staff account (teacher) via admin-create → 201, temp password returned.
 *  5. admin-create with role=sysadmin → 400 (sysadmin not in ADMIN_CREATABLE_ROLES).
 *  6. safetyofficer account cannot log in (Inactive after migration 003).
 *  7. Approving without student_record_id when role=student → 422.
 *
 * Run: node test-t10c.js
 */

const http   = require('http');
const db     = require('./src/repositories/db');
const bcrypt = require('bcryptjs');

// ---------------------------------------------------------------------------
// Seed minimal test fixtures
// ---------------------------------------------------------------------------
const adminRole   = db.prepare("SELECT id FROM roles WHERE name = 'sysadmin'").get();
const teacherRole = db.prepare("SELECT id FROM roles WHERE name = 'teacher'").get();
const soRole      = db.prepare("SELECT id FROM roles WHERE name = 'safetyofficer'").get();

if (!adminRole || !teacherRole) {
  console.error('FATAL: required roles not found. Run the seed first.');
  process.exit(1);
}

function upsertUser(username, email, roleId, status, extra = {}) {
  const hash = bcrypt.hashSync('TestPass1!', 10);
  db.prepare(`
    INSERT INTO users (username, email, password_hash, full_name, role_id, status, password_reset_required)
    VALUES (?, ?, ?, ?, ?, ?, 0)
    ON CONFLICT(username) DO UPDATE SET
      password_hash = excluded.password_hash,
      role_id = excluded.role_id,
      status = excluded.status,
      password_reset_required = 0
  `).run(username, email, hash, username, roleId, status);
  return db.prepare('SELECT id FROM users WHERE username = ?').get(username).id;
}

const adminId = upsertUser('t10c_admin',   't10c_admin@test.local',   adminRole.id,   'Active');
const teacher = upsertUser('t10c_teacher', 't10c_teacher@test.local', teacherRole.id, 'Active');

// Create a safetyofficer account (Inactive — as migration 003 sets them)
let soId = null;
if (soRole) {
  soId = upsertUser('t10c_safety', 't10c_safety@test.local', soRole.id, 'Inactive');
}

// Clean up signup test users from previous runs
db.prepare('PRAGMA foreign_keys = OFF').run();
db.prepare("DELETE FROM notifications WHERE user_id IN (SELECT id FROM users WHERE username IN ('t10c_signuptest','t10c_roletest','t10c_newstaff'))").run();
db.prepare("DELETE FROM user_sessions  WHERE user_id IN (SELECT id FROM users WHERE username IN ('t10c_signuptest','t10c_roletest','t10c_newstaff'))").run();
db.prepare("DELETE FROM users WHERE username IN ('t10c_signuptest','t10c_roletest','t10c_newstaff')").run();
db.prepare('PRAGMA foreign_keys = ON').run();

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------
const app    = require('./src/app');
const server = http.createServer(app);
const PORT   = 3095;

let passed = 0, failed = 0;
function pass(name) { console.log(`  PASS  ${name}`); passed++; }
function fail(name, detail) { console.error(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); failed++; }

function request({ method, path, body, cookie, csrf }) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const headers = { 'Content-Type': 'application/json' };
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload);
    if (cookie) headers['Cookie'] = cookie;
    if (csrf)   headers['X-CSRF-Token'] = csrf;
    const req = http.request({ hostname: '127.0.0.1', port: PORT, path, method, headers }, res => {
      let raw = '';
      res.on('data', c => raw += c);
      res.on('end', () => {
        let body = null;
        try { body = JSON.parse(raw); } catch (_) { body = raw; }
        resolve({ status: res.statusCode, headers: res.headers, body });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function extractCookie(header) {
  if (!header) return null;
  const val = Array.isArray(header) ? header[0] : header;
  return val.split(';')[0];
}
function mergeCookies(a, b) {
  if (!a) return b; if (!b) return a;
  const map = new Map();
  for (const p of [...a.split('; '), ...b.split('; ')]) { const [n] = p.split('='); map.set(n, p); }
  return [...map.values()].join('; ');
}
async function getCsrf(sessionCookie) {
  const r = await request({ method: 'GET', path: '/api/csrf-token', cookie: sessionCookie });
  return { token: r.body.csrfToken, cookie: extractCookie(r.headers['set-cookie']) };
}
async function login(username, password) {
  const c = await getCsrf();
  const r = await request({ method: 'POST', path: '/api/auth/login',
    body: { username, password }, cookie: c.cookie, csrf: c.token });
  if (r.status !== 200) return null;
  const sess = extractCookie(r.headers['set-cookie']);
  return mergeCookies(sess, c.cookie);
}
async function authed(sessionCookie, method, path, body) {
  const c = await getCsrf(sessionCookie);
  return request({ method, path, body, cookie: mergeCookies(sessionCookie, c.cookie), csrf: c.token });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
async function runTests() {
  console.log('\n=== T-10C: Account & Role Rule Tests ===\n');

  // 1. Signup creates Pending Student
  {
    const c = await getCsrf();
    const r = await request({
      method: 'POST', path: '/api/users/signup',
      body: { full_name: 'T10C Signup', id_number: 'T10C-001', email: 't10csignup@test.local',
              username: 't10c_signuptest', password: 'TestPass1!', confirm_password: 'TestPass1!' },
      cookie: c.cookie, csrf: c.token,
    });
    if (r.status === 201) {
      pass('Signup → 201');
    } else {
      fail('Signup → 201', `${r.status} ${JSON.stringify(r.body)}`);
    }
    const row = db.prepare("SELECT status, role_id FROM users WHERE username='t10c_signuptest'").get();
    const studentId = db.prepare("SELECT id FROM roles WHERE name='student'").get().id;
    if (row && row.status === 'Pending') {
      pass('Signup → status is Pending');
    } else {
      fail('Signup → status is Pending', `status=${row && row.status}`);
    }
    if (row && row.role_id === studentId) {
      pass('Signup → role is student');
    } else {
      fail('Signup → role is student', `role_id=${row && row.role_id}, expected ${studentId}`);
    }
  }

  // 2. Signup with role/role_id/sysadmin in body — still stored as Pending Student
  {
    const c = await getCsrf();
    const r = await request({
      method: 'POST', path: '/api/users/signup',
      body: { full_name: 'T10C RoleTest', id_number: 'T10C-002', email: 't10crole@test.local',
              username: 't10c_roletest', password: 'TestPass1!', confirm_password: 'TestPass1!',
              role: 'sysadmin', role_id: 1, requested_role: 'teacher', status: 'Active' },
      cookie: c.cookie, csrf: c.token,
    });
    if (r.status === 201) {
      const row = db.prepare("SELECT status, role_id FROM users WHERE username='t10c_roletest'").get();
      const studentId = db.prepare("SELECT id FROM roles WHERE name='student'").get().id;
      if (row && row.status === 'Pending' && row.role_id === studentId) {
        pass('Signup with role fields → stored as Pending Student (fields ignored)');
      } else {
        fail('Signup with role fields → stored as Pending Student', `status=${row && row.status}, role_id=${row && row.role_id}`);
      }
    } else {
      fail('Signup with role fields → 201', `${r.status} ${JSON.stringify(r.body)}`);
    }
  }

  // Log in as admin and teacher
  const adminCookie   = await login('t10c_admin', 'TestPass1!');
  const teachCookie   = await login('t10c_teacher', 'TestPass1!');
  if (adminCookie)  { pass('Admin login → 200'); }
  else              { fail('Admin login → 200', 'could not log in'); }
  if (teachCookie)  { pass('Teacher login → 200'); }
  else              { fail('Teacher login → 200', 'could not log in'); }

  // 3. Non-admin cannot call admin-create → 403
  if (teachCookie) {
    const r = await authed(teachCookie, 'POST', '/api/users/admin-create', {
      full_name: 'Ghost', id_number: 'GH-001', email: 'ghost@test.local',
      username: 'ghost_staff', role: 'teacher',
    });
    if (r.status === 403) {
      pass('Non-admin POST /api/users/admin-create → 403');
    } else {
      fail('Non-admin POST /api/users/admin-create → 403', `status=${r.status}`);
    }
  }

  // 4. Admin creates a staff account via admin-create → 201, temp_password returned
  if (adminCookie) {
    const r = await authed(adminCookie, 'POST', '/api/users/admin-create', {
      full_name: 'T10C Staff', id_number: 'T10C-STF-001', email: 't10cstaff@test.local',
      username: 't10c_newstaff', role: 'teacher',
    });
    if (r.status === 201 && r.body && r.body.temp_password && r.body.user) {
      pass('Admin admin-create → 201 with temp_password');
      const row = db.prepare("SELECT status, role_id FROM users WHERE username='t10c_newstaff'").get();
      const teacherId2 = db.prepare("SELECT id FROM roles WHERE name='teacher'").get().id;
      if (row && row.status === 'Active' && row.role_id === teacherId2) {
        pass('Admin-created staff account is Active with correct role');
      } else {
        fail('Admin-created staff account is Active with correct role',
          `status=${row && row.status}, role_id=${row && row.role_id}`);
      }
    } else {
      fail('Admin admin-create → 201 with temp_password', `${r.status} ${JSON.stringify(r.body)}`);
    }
  }

  // 5. admin-create with role=sysadmin → 400
  if (adminCookie) {
    const r = await authed(adminCookie, 'POST', '/api/users/admin-create', {
      full_name: 'Bad Admin', id_number: 'BAD-001', email: 'badmin@test.local',
      username: 'badmin_user', role: 'sysadmin',
    });
    if (r.status === 400 && r.body && r.body.error && r.body.error.includes('teacher, guidance, schoolhead')) {
      pass('admin-create with role=sysadmin → 400');
    } else {
      fail('admin-create with role=sysadmin → 400', `${r.status} ${JSON.stringify(r.body)}`);
    }
  }

  // 6. safetyofficer account cannot log in (Inactive)
  if (soRole && soId) {
    const c = await getCsrf();
    const r = await request({
      method: 'POST', path: '/api/auth/login',
      body: { username: 't10c_safety', password: 'TestPass1!' },
      cookie: c.cookie, csrf: c.token,
    });
    if (r.status === 401 && r.body && r.body.error && r.body.error.toLowerCase().includes('deactivated')) {
      pass('safetyofficer account login → 401 deactivated');
    } else {
      fail('safetyofficer account login → 401 deactivated', `${r.status} ${JSON.stringify(r.body)}`);
    }
  } else {
    pass('safetyofficer role not present — skip login test');
  }

  // 7. Approving student without student_record_id → 422
  if (adminCookie) {
    const signupRow = db.prepare("SELECT id FROM users WHERE username='t10c_signuptest'").get();
    if (signupRow) {
      const r = await authed(adminCookie, 'PATCH', `/api/users/${signupRow.id}/status`,
        { status: 'Active', role: 'student' });
      if (r.status === 422 && r.body && r.body.error && r.body.error.includes('student_record_id')) {
        pass('Approve student without student_record_id → 422');
      } else {
        fail('Approve student without student_record_id → 422', `${r.status} ${JSON.stringify(r.body)}`);
      }
    }
  }

  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
  server.close(() => process.exit(failed > 0 ? 1 : 0));
}

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Test server started on port ${PORT}`);
  runTests().catch(err => {
    console.error('Unexpected error:', err);
    server.close(() => process.exit(1));
  });
});
