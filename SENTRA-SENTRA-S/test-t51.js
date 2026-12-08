'use strict';

/**
 * test-t51.js — Social login (OAuth) integration tests.
 *
 * Provider calls are mocked: the oauth.service is monkey-patched before
 * requiring app.js so no real HTTPS calls are made.
 *
 * Covers:
 *  1. Matching verified email → linked identity created → logs in → redirects to dashboard.
 *  2. Same provider returns same identity again → still logs in (identity already linked).
 *  3. Unmatched verified email → Pending Student account created, redirect to login?social_pending=1.
 *  4. Pending account → cannot log in → redirected with social_error message.
 *  5. Facebook with no email → refused, redirected with social_error.
 *  6. Provider returns unverified email → refused with social_error.
 *  7. Invalid (missing / mismatched) state → refused.
 *  8. /api/public/config reports social_providers correctly when configured.
 *
 * Run: node test-t51.js
 */

const http   = require('http');
const db     = require('./src/repositories/db');
const bcrypt = require('bcryptjs');

// ── Inject mock OAuth service BEFORE requiring app ────────────────────────────
// We override the module in require cache.
const oauthPath = require.resolve('./src/services/oauth.service');

// A mock profile that tests can mutate
let _mockProfile = { id: 'google-123', email: 'alice@test.local', emailVerified: true, name: 'Alice Test' };
let _mockProvider = 'google';
let _mockError = null;

const mockOAuthSvc = {
  google: {
    isConfigured: () => true,
    buildAuthorizeUrl: (state) => '/mock-google-auth?state=' + state,
    fetchProfile: async () => {
      if (_mockError) throw new Error(_mockError);
      return { ..._mockProfile };
    },
  },
  facebook: {
    isConfigured: () => true,
    buildAuthorizeUrl: (state) => '/mock-fb-auth?state=' + state,
    fetchProfile: async () => {
      if (_mockError) throw new Error(_mockError);
      return { ..._mockProfile };
    },
  },
  generateState:       () => 'test-state-hex',
  validateState:       (s, r) => s === r,
  configuredProviders: () => ['google', 'facebook'],
};
require.cache[oauthPath] = { id: oauthPath, filename: oauthPath, loaded: true, exports: mockOAuthSvc };

// ── Seed test data ────────────────────────────────────────────────────────────
const adminRole   = db.prepare("SELECT id FROM roles WHERE name='sysadmin'").get();
const teacherRole = db.prepare("SELECT id FROM roles WHERE name='teacher'").get();
const studentRole = db.prepare("SELECT id FROM roles WHERE name='student'").get();
if (!adminRole || !teacherRole || !studentRole) {
  console.error('FATAL: required roles not found. Run the seed first.');
  process.exit(1);
}

function upsertUser(username, email, roleId, status, extra = {}) {
  const hash = bcrypt.hashSync('Pass1!Test', 10);
  db.prepare(`
    INSERT INTO users (username,email,password_hash,full_name,role_id,status,password_reset_required)
    VALUES (?,?,?,?,?,?,0)
    ON CONFLICT(username) DO UPDATE SET
      email=excluded.email, password_hash=excluded.password_hash,
      role_id=excluded.role_id, status=excluded.status, password_reset_required=0
  `).run(username, email.toLowerCase(), hash, username, roleId, status);
  if (extra.student_record_id !== undefined) {
    db.prepare('UPDATE users SET student_record_id=? WHERE username=?').run(extra.student_record_id, username);
  }
  return db.prepare('SELECT id FROM users WHERE username=?').get(username).id;
}

// Active teacher whose email matches the Google profile
const teacherId = upsertUser('t51_teacher', 'alice@test.local', teacherRole.id, 'Active');

// Clean up social identities + test accounts from previous runs
db.prepare("DELETE FROM social_identities WHERE user_id IN (SELECT id FROM users WHERE username LIKE 't51_%')").run();
db.prepare("DELETE FROM users WHERE username LIKE 't51_new_%'").run();

// ── Server ────────────────────────────────────────────────────────────────────
const app    = require('./src/app');
const server = http.createServer(app);
const PORT   = 3097;

let passed = 0, failed = 0;
function pass(name) { console.log('  PASS  ' + name); passed++; }
function fail(name, detail) { console.error('  FAIL  ' + name + (detail ? ' — ' + detail : '')); failed++; }

function req({ method, path, body, cookie }) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const headers = { 'Content-Type': 'application/json' };
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload);
    if (cookie)  headers['Cookie'] = cookie;
    const r = http.request({ hostname: '127.0.0.1', port: PORT, path, method, headers }, res => {
      let raw = '';
      res.on('data', c => raw += c);
      res.on('end', () => {
        let body = null;
        try { body = JSON.parse(raw); } catch (_) { body = raw; }
        resolve({ status: res.statusCode, headers: res.headers, body, location: res.headers.location });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

function extractCookie(h) {
  if (!h) return null;
  const v = Array.isArray(h) ? h[0] : h;
  return v ? v.split(';')[0] : null;
}

// Simulate the full OAuth callback: GET /auth/:provider, extract state from
// Location, then GET /auth/:provider/callback?code=test&state=...
async function oauthCallback(provider, sessionCookie) {
  // 1. Start: GET /auth/:provider to get a session with oauthState set
  const start = await req({ method: 'GET', path: '/auth/' + provider, cookie: sessionCookie });
  const setCookie = extractCookie(start.headers['set-cookie']);
  const cookieForCallback = setCookie || sessionCookie;

  // State is always 'test-state-hex' from our mock
  const state = 'test-state-hex';

  // 2. Callback: GET /auth/:provider/callback?code=test&state=test-state-hex
  const cb = await req({
    method: 'GET',
    path: '/auth/' + provider + '/callback?code=test-code&state=' + state,
    cookie: cookieForCallback,
  });
  return cb;
}

// ── Tests ─────────────────────────────────────────────────────────────────────
async function run() {
  console.log('\n=== T-51: Social Login (OAuth) Tests ===\n');

  // ── 1. Matching verified email → linked identity → logs in → dashboard redirect
  {
    _mockProfile = { id: 'google-teacher-1', email: 'alice@test.local', emailVerified: true, name: 'Alice Test' };
    _mockError = null;
    // Clear any prior identity link for this test user
    db.prepare('DELETE FROM social_identities WHERE user_id=?').run(teacherId);

    const r = await oauthCallback('google');
    if (r.status === 302 && r.location && r.location.includes('dashboard')) {
      pass('Matching email → linked identity → 302 to dashboard');
    } else if (r.status === 302 && r.location && r.location.includes('social_error')) {
      fail('Matching email → 302 to dashboard', 'got error redirect: ' + r.location);
    } else {
      fail('Matching email → 302 to dashboard', r.status + ' ' + r.location);
    }

    // Verify the social identity was linked
    const link = db.prepare("SELECT user_id FROM social_identities WHERE provider='google' AND provider_user_id='google-teacher-1'").get();
    if (link && link.user_id === teacherId) {
      pass('Social identity linked to correct user');
    } else {
      fail('Social identity linked', JSON.stringify(link));
    }
  }

  // ── 2. Same identity → already linked → still logs in
  {
    const r = await oauthCallback('google');
    if (r.status === 302 && r.location && r.location.includes('dashboard')) {
      pass('Already-linked identity → 302 to dashboard');
    } else {
      fail('Already-linked identity → 302 to dashboard', r.status + ' ' + r.location);
    }
  }

  // ── 3. Unmatched verified email → creates Pending Student
  {
    _mockProfile = { id: 'google-new-999', email: 't51_newstudent@test.local', emailVerified: true, name: 'New Student' };
    db.prepare("DELETE FROM users WHERE username LIKE 't51new%'").run();

    const r = await oauthCallback('google');
    if (r.status === 302 && r.location && r.location.includes('social_pending')) {
      pass('Unmatched email → Pending Student created → redirect social_pending');
    } else {
      fail('Unmatched email → social_pending redirect', r.status + ' ' + r.location);
    }

    const newUser = db.prepare("SELECT status, role_id FROM users WHERE email='t51_newstudent@test.local'").get();
    if (newUser && newUser.status === 'Pending' && newUser.role_id === studentRole.id) {
      pass('New account is Pending Student');
    } else {
      fail('New account is Pending Student', JSON.stringify(newUser));
    }
  }

  // ── 4. Pending account → cannot log in → social_error redirect
  {
    // The account from test 3 is pending; use same email
    _mockProfile = { id: 'google-new-999', email: 't51_newstudent@test.local', emailVerified: true, name: 'New Student' };
    const r = await oauthCallback('google');
    if (r.status === 302 && r.location && r.location.includes('social_error')) {
      const decoded = decodeURIComponent(r.location);
      if (decoded.toLowerCase().includes('pending')) {
        pass('Pending account → social_error with pending message');
      } else {
        fail('Pending account → pending message in social_error', r.location);
      }
    } else {
      fail('Pending account → social_error redirect', r.status + ' ' + r.location);
    }
  }

  // ── 5. Facebook with no email → refused
  {
    _mockProfile = { id: 'fb-no-email', email: null, emailVerified: false, name: 'No Email FB' };
    const r = await oauthCallback('facebook');
    if (r.status === 302 && r.location && r.location.includes('social_error')) {
      pass('Facebook no email → social_error redirect');
    } else {
      fail('Facebook no email → social_error', r.status + ' ' + r.location);
    }
  }

  // ── 6. Unverified email → refused
  {
    _mockProfile = { id: 'google-unverified', email: 'unverified@test.local', emailVerified: false, name: 'Unverified' };
    const r = await oauthCallback('google');
    if (r.status === 302 && r.location && r.location.includes('social_error')) {
      pass('Unverified email → social_error redirect');
    } else {
      fail('Unverified email → social_error', r.status + ' ' + r.location);
    }
  }

  // ── 7. Missing / mismatched state → refused
  {
    // Call callback directly with wrong state (no prior /auth/google call sets oauthState)
    const r = await req({ method: 'GET', path: '/auth/google/callback?code=test&state=wrong-state' });
    if (r.status === 302 && r.location && r.location.includes('social_error')) {
      pass('Invalid state → social_error redirect');
    } else {
      fail('Invalid state → social_error', r.status + ' ' + r.location);
    }
  }

  // ── 8. /api/public/config reports both providers
  {
    const r = await req({ method: 'GET', path: '/api/public/config' });
    if (r.status === 200 && r.body && Array.isArray(r.body.social_providers)) {
      if (r.body.social_providers.includes('google') && r.body.social_providers.includes('facebook')) {
        pass('/api/public/config reports google and facebook in social_providers');
      } else {
        fail('/api/public/config social_providers', JSON.stringify(r.body.social_providers));
      }
    } else {
      fail('/api/public/config → 200 with social_providers', r.status + ' ' + JSON.stringify(r.body));
    }
  }

  console.log('\n=== Results: ' + passed + ' passed, ' + failed + ' failed ===\n');
  server.close(() => process.exit(failed > 0 ? 1 : 0));
}

server.listen(PORT, '127.0.0.1', () => {
  console.log('Test server started on port ' + PORT);
  run().catch(err => { console.error('Unexpected:', err); server.close(() => process.exit(1)); });
});
