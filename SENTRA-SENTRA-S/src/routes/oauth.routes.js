'use strict';

/**
 * src/routes/oauth.routes.js
 *
 * Social login via OAuth 2.0 authorization-code flow.
 * Mounted at / (root) so the redirect URIs are:
 *   GET /auth/google
 *   GET /auth/google/callback
 *   GET /auth/facebook
 *   GET /auth/facebook/callback
 *
 * These routes are intentionally outside /api/ so the CSRF middleware
 * does not apply; CSRF is prevented by the `state` parameter instead.
 *
 * Rules (from task spec):
 *   1. Social login identifies a person; it never grants access on its own.
 *   2. Match by verified email to an existing account.
 *   3. No matching account → create a Pending Student (same as normal signup).
 *   4. Facebook returns no email → refuse with a message.
 *   5. Inactive / Rejected / Pending → refused (same as password login).
 *   6. Forced password change does not apply to social-only logins.
 *   7. Session is regenerated on login.
 *   8. Audit-logged always.
 */

const express  = require('express');
const rateLimit = require('express-rate-limit');
const bcrypt   = require('bcryptjs');
const crypto   = require('crypto');
const db       = require('../repositories/db');
const { log: auditLog } = require('../services/audit.service');
const { create: createNotification, createForRole } = require('../services/notification.service');
const oauthSvc = require('../services/oauth.service');
const { ROLE_HOME } = require('../utils/role-home');

const router = express.Router();

// Apply the same rate limit as the login endpoint
const oauthLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many requests. Please try again later.',
});

// ── Providers map ─────────────────────────────────────────────────────────────
const PROVIDERS = {
  google:   oauthSvc.google,
  facebook: oauthSvc.facebook,
};

// ── Helper: redirect to login page with an error message in the query ─────────
function loginRedirect(res, msg) {
  return res.redirect('/login.html?social_error=' + encodeURIComponent(msg));
}

// ── Helper: finish a successful OAuth login (shared with both providers) ──────
function finishLogin(req, res, user) {
  req.session.regenerate((err) => {
    if (err) return loginRedirect(res, 'Session error. Please try again.');

    req.session.userId     = user.id;
    req.session.loginAt    = Date.now();
    req.session.last_active = Date.now();

    req.session.save((saveErr) => {
      if (saveErr) return loginRedirect(res, 'Session error. Please try again.');

      try {
        db.prepare('INSERT OR IGNORE INTO user_sessions (sid, user_id) VALUES (?, ?)').run(req.sessionID, user.id);
      } catch (dbErr) {
        console.error('[oauth] user_sessions insert:', dbErr.message);
      }

      auditLog({
        actorId:     user.id,
        actorName:   user.full_name,
        actorRole:   user.role,
        actionType:  'SOCIAL_LOGIN',
        targetTable: 'users',
        targetId:    user.id,
        ipAddress:   req.ip,
      });

      return res.redirect(ROLE_HOME[user.role] || '/dashboard-admin.html');
    });
  });
}

// ── Helper: load a full user row with role name ───────────────────────────────
function findUserWithRole(id) {
  return db.prepare(`
    SELECT u.id, u.username, u.email, u.full_name, u.status,
           u.student_record_id, u.password_reset_required,
           r.name AS role
    FROM users u JOIN roles r ON r.id = u.role_id
    WHERE u.id = ?
  `).get(id);
}

// ── GET /auth/:provider ────────────────────────────────────────────────────────
router.get('/auth/:provider', oauthLimiter, (req, res) => {
  const provider = PROVIDERS[req.params.provider];
  if (!provider || !provider.isConfigured()) {
    return res.status(404).send('Provider not configured.');
  }

  const state = oauthSvc.generateState();
  req.session.oauthState = state;

  req.session.save((err) => {
    if (err) return loginRedirect(res, 'Session error. Please try again.');
    return res.redirect(provider.buildAuthorizeUrl(state));
  });
});

// ── GET /auth/:provider/callback ──────────────────────────────────────────────
router.get('/auth/:provider/callback', oauthLimiter, async (req, res) => {
  const providerName = req.params.provider;
  const provider = PROVIDERS[providerName];
  if (!provider || !provider.isConfigured()) {
    return res.status(404).send('Provider not configured.');
  }

  const { code, state, error } = req.query;

  // Provider returned an error (e.g. user denied access)
  if (error) {
    auditLog({ actorId: null, actorName: 'unknown', actorRole: 'unknown',
      actionType: 'SOCIAL_LOGIN_FAILED', ipAddress: req.ip,
      newValues: { provider: providerName, error } });
    return loginRedirect(res, 'Sign-in was cancelled or denied.');
  }

  // Validate state to prevent CSRF
  if (!oauthSvc.validateState(req.session.oauthState, state)) {
    auditLog({ actorId: null, actorName: 'unknown', actorRole: 'unknown',
      actionType: 'SOCIAL_LOGIN_FAILED', ipAddress: req.ip,
      newValues: { provider: providerName, reason: 'invalid_state' } });
    return loginRedirect(res, 'Invalid session state. Please try again.');
  }

  // Clear state so it cannot be reused
  delete req.session.oauthState;

  if (!code) {
    return loginRedirect(res, 'No authorisation code received. Please try again.');
  }

  let profile;
  try {
    profile = await provider.fetchProfile(code);
  } catch (err) {
    console.error('[oauth] fetchProfile error:', err.message);
    auditLog({ actorId: null, actorName: 'unknown', actorRole: 'unknown',
      actionType: 'SOCIAL_LOGIN_FAILED', ipAddress: req.ip,
      newValues: { provider: providerName, error: err.message } });
    return loginRedirect(res, 'Could not retrieve your profile from ' + providerName + '. Please try again.');
  }

  // ── Facebook: no email → refuse ──────────────────────────────────────────
  if (!profile.email) {
    auditLog({ actorId: null, actorName: profile.name || 'unknown', actorRole: 'unknown',
      actionType: 'SOCIAL_LOGIN_FAILED', ipAddress: req.ip,
      newValues: { provider: providerName, reason: 'no_email', provider_user_id: profile.id } });
    return loginRedirect(res,
      'Your Facebook account did not share a verified email address. ' +
      'Please use Google sign-in, or sign up with username and password.');
  }

  // ── Unverified email → refuse ─────────────────────────────────────────────
  if (!profile.emailVerified) {
    auditLog({ actorId: null, actorName: profile.name || 'unknown', actorRole: 'unknown',
      actionType: 'SOCIAL_LOGIN_FAILED', ipAddress: req.ip,
      newValues: { provider: providerName, reason: 'unverified_email', provider_user_id: profile.id } });
    return loginRedirect(res,
      'Your ' + providerName + ' email address is not verified. ' +
      'Please verify it and try again, or sign in with username and password.');
  }

  // ── Check if this provider identity is already linked ────────────────────
  const existingLink = db.prepare(`
    SELECT user_id FROM social_identities WHERE provider = ? AND provider_user_id = ?
  `).get(providerName, profile.id);

  if (existingLink) {
    // Known identity — load the user
    const user = findUserWithRole(existingLink.user_id);
    if (!user) {
      return loginRedirect(res, 'Account not found. Please contact the administrator.');
    }
    return handleExistingUser(req, res, user, providerName, profile);
  }

  // ── No existing identity link — try to match by email ────────────────────
  const userByEmail = db.prepare(`
    SELECT u.id FROM users u WHERE u.email = ?
  `).get(profile.email.toLowerCase());

  if (userByEmail) {
    const user = findUserWithRole(userByEmail.id);
    if (!user) return loginRedirect(res, 'Account not found.');

    // Link this provider identity to the matched account
    try {
      db.prepare(`
        INSERT INTO social_identities (user_id, provider, provider_user_id)
        VALUES (?, ?, ?)
      `).run(user.id, providerName, profile.id);
    } catch (err) {
      // UNIQUE constraint — this provider identity is already linked to a different account
      auditLog({ actorId: null, actorName: profile.email, actorRole: 'unknown',
        actionType: 'SOCIAL_LOGIN_FAILED', ipAddress: req.ip,
        newValues: { provider: providerName, reason: 'duplicate_link', email: profile.email } });
      return loginRedirect(res, 'This ' + providerName + ' account is already linked to a different user.');
    }

    auditLog({ actorId: user.id, actorName: user.full_name, actorRole: user.role || 'unknown',
      actionType: 'SOCIAL_IDENTITY_LINKED', targetTable: 'users', targetId: user.id, ipAddress: req.ip,
      newValues: { provider: providerName, provider_user_id: profile.id } });

    return handleExistingUser(req, res, user, providerName, profile);
  }

  // ── No account found — create a Pending Student ───────────────────────────
  const studentRole = db.prepare("SELECT id FROM roles WHERE name = 'student'").get();
  if (!studentRole) {
    return loginRedirect(res, 'Server configuration error. Please contact the administrator.');
  }

  // Generate a unique username from the email local part
  const baseUsername = profile.email.split('@')[0].replace(/[^a-z0-9_]/gi, '').slice(0, 30) || 'user';
  let username = baseUsername;
  let suffix = 1;
  while (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) {
    username = baseUsername + suffix++;
    if (suffix > 9999) username = baseUsername + crypto.randomBytes(4).toString('hex');
  }

  // Social-only accounts have NULL password_hash
  const now = new Date().toISOString();
  const result = db.prepare(`
    INSERT INTO users (username, email, password_hash, full_name, role_id, status, password_reset_required, requested_role, created_at, updated_at)
    VALUES (?, ?, NULL, ?, ?, 'Pending', 0, 'student', ?, ?)
  `).run(username, profile.email.toLowerCase(), profile.name, studentRole.id, now, now);

  const newUserId = result.lastInsertRowid;

  // Link identity
  db.prepare(`
    INSERT INTO social_identities (user_id, provider, provider_user_id) VALUES (?, ?, ?)
  `).run(newUserId, providerName, profile.id);

  // Notify sysadmins
  try {
    createForRole('sysadmin', {
      type:    'Account Approval',
      title:   'New student account request',
      message: `New student account via ${providerName}: ${profile.name} (${profile.email}). Pending approval.`,
    });
  } catch (err) {
    console.error('[oauth] notification error:', err.message);
  }

  auditLog({ actorId: null, actorName: profile.email, actorRole: 'student',
    actionType: 'SOCIAL_SIGNUP', targetTable: 'users', targetId: newUserId, ipAddress: req.ip,
    newValues: { provider: providerName, email: profile.email, requested_role: 'student' } });

  // Redirect to login page with a "pending" message
  return res.redirect('/login.html?social_pending=1');
});

// ── Shared handler for returning users ────────────────────────────────────────
function handleExistingUser(req, res, user, providerName, profile) {
  if (user.status === 'Pending') {
    auditLog({ actorId: null, actorName: user.full_name, actorRole: user.role || 'unknown',
      actionType: 'SOCIAL_LOGIN_FAILED', targetTable: 'users', targetId: user.id, ipAddress: req.ip,
      newValues: { provider: providerName, reason: 'account_pending' } });
    return loginRedirect(res, 'Your account is pending approval.');
  }
  if (user.status === 'Inactive') {
    auditLog({ actorId: null, actorName: user.full_name, actorRole: user.role || 'unknown',
      actionType: 'SOCIAL_LOGIN_FAILED', targetTable: 'users', targetId: user.id, ipAddress: req.ip,
      newValues: { provider: providerName, reason: 'account_inactive' } });
    return loginRedirect(res, 'Your account has been deactivated.');
  }
  if (user.status === 'Rejected') {
    auditLog({ actorId: null, actorName: user.full_name, actorRole: user.role || 'unknown',
      actionType: 'SOCIAL_LOGIN_FAILED', targetTable: 'users', targetId: user.id, ipAddress: req.ip,
      newValues: { provider: providerName, reason: 'account_rejected' } });
    return loginRedirect(res, 'Your account application was rejected.');
  }
  if (user.status !== 'Active') {
    return loginRedirect(res, 'Your account is not active.');
  }

  // Student must have a linked student record
  if (user.role === 'student' && !user.student_record_id) {
    auditLog({ actorId: null, actorName: user.full_name, actorRole: 'student',
      actionType: 'SOCIAL_LOGIN_FAILED', targetTable: 'users', targetId: user.id, ipAddress: req.ip,
      newValues: { provider: providerName, reason: 'no_student_record' } });
    return loginRedirect(res, 'Account configuration incomplete. Contact the system administrator.');
  }

  // Note: forced password change (password_reset_required) does not apply to social-only logins
  return finishLogin(req, res, user);
}

module.exports = router;
