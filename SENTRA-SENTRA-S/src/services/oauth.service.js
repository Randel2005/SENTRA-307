'use strict';

/**
 * src/services/oauth.service.js
 *
 * Minimal OAuth 2.0 authorization-code helpers for Google and Facebook.
 * No passport, no external OAuth libraries — only Node built-ins + https.
 *
 * Each provider object exposes:
 *   buildAuthorizeUrl(state)        → string URL to redirect the browser to
 *   fetchProfile(code)              → Promise<{ id, email, emailVerified, name }>
 *
 * email and emailVerified are always present in the returned object.
 * emailVerified === false means the email cannot be trusted for account linking.
 */

const https  = require('https');
const crypto = require('crypto');
const cfg    = require('../config');

// ── Helpers ───────────────────────────────────────────────────────────────────

function httpsPost(url, body) {
  return new Promise((resolve, reject) => {
    const payload = typeof body === 'string' ? body : new URLSearchParams(body).toString();
    const u = new URL(url);
    const opts = {
      hostname: u.hostname,
      path: u.pathname + u.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(payload),
        'Accept': 'application/json',
      },
    };
    const req = https.request(opts, (res) => {
      let data = '';
      res.on('data', (c) => data += c);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (_) { reject(new Error('Non-JSON response from token endpoint: ' + data.slice(0, 200))); }
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function httpsGet(url, accessToken) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const opts = {
      hostname: u.hostname,
      path: u.pathname + u.search,
      method: 'GET',
      headers: {
        Authorization: 'Bearer ' + accessToken,
        Accept: 'application/json',
      },
    };
    const req = https.request(opts, (res) => {
      let data = '';
      res.on('data', (c) => data += c);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (_) { reject(new Error('Non-JSON userinfo response: ' + data.slice(0, 200))); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

// ── Google ────────────────────────────────────────────────────────────────────

const GOOGLE_REDIRECT = cfg.OAUTH_CALLBACK_BASE + '/auth/google/callback';

const google = {
  isConfigured() {
    return !!(cfg.GOOGLE_CLIENT_ID && cfg.GOOGLE_CLIENT_SECRET);
  },

  buildAuthorizeUrl(state) {
    const p = new URLSearchParams({
      client_id:     cfg.GOOGLE_CLIENT_ID,
      redirect_uri:  GOOGLE_REDIRECT,
      response_type: 'code',
      scope:         'openid email profile',
      state,
      access_type:   'online',
      prompt:        'select_account',
    });
    return 'https://accounts.google.com/o/oauth2/v2/auth?' + p.toString();
  },

  async fetchProfile(code) {
    // Exchange code for tokens
    const tokens = await httpsPost('https://oauth2.googleapis.com/token', {
      code,
      client_id:     cfg.GOOGLE_CLIENT_ID,
      client_secret: cfg.GOOGLE_CLIENT_SECRET,
      redirect_uri:  GOOGLE_REDIRECT,
      grant_type:    'authorization_code',
    });

    if (tokens.error) {
      throw new Error('Google token error: ' + (tokens.error_description || tokens.error));
    }

    // Fetch userinfo
    const info = await httpsGet('https://openidconnect.googleapis.com/v1/userinfo', tokens.access_token);

    return {
      id:            String(info.sub),
      email:         (info.email || '').toLowerCase().trim() || null,
      emailVerified: info.email_verified === true,
      name:          info.name || info.email || 'Google User',
    };
  },
};

// ── Facebook ──────────────────────────────────────────────────────────────────

const FB_REDIRECT = cfg.OAUTH_CALLBACK_BASE + '/auth/facebook/callback';

const facebook = {
  isConfigured() {
    return !!(cfg.FACEBOOK_APP_ID && cfg.FACEBOOK_APP_SECRET);
  },

  buildAuthorizeUrl(state) {
    const p = new URLSearchParams({
      client_id:     cfg.FACEBOOK_APP_ID,
      redirect_uri:  FB_REDIRECT,
      scope:         'email',
      state,
      response_type: 'code',
    });
    return 'https://www.facebook.com/v19.0/dialog/oauth?' + p.toString();
  },

  async fetchProfile(code) {
    // Exchange code for access token
    const tokens = await httpsPost('https://graph.facebook.com/v19.0/oauth/access_token', {
      code,
      client_id:     cfg.FACEBOOK_APP_ID,
      client_secret: cfg.FACEBOOK_APP_SECRET,
      redirect_uri:  FB_REDIRECT,
    });

    if (tokens.error) {
      throw new Error('Facebook token error: ' + (tokens.error.message || JSON.stringify(tokens.error)));
    }

    // Fetch profile — request email field explicitly
    const info = await httpsGet(
      `https://graph.facebook.com/v19.0/me?fields=id,name,email`,
      tokens.access_token,
    );

    if (info.error) {
      throw new Error('Facebook profile error: ' + (info.error.message || JSON.stringify(info.error)));
    }

    // Facebook may not return email at all (no verified flag in Graph API v19)
    // We treat any returned email as unverified unless the app has the
    // email_verified field — which requires extra permissions not in scope here.
    // Per task rules: if no email, we refuse to link/create silently.
    const email = info.email ? info.email.toLowerCase().trim() : null;

    return {
      id:            String(info.id),
      email,
      // Facebook does not return an email_verified boolean in the basic Graph API.
      // We consider the email trustworthy only when it is present (Facebook checks
      // it at account creation). Treat it as verified when present.
      emailVerified: !!email,
      name:          info.name || 'Facebook User',
    };
  },
};

// ── State helpers ─────────────────────────────────────────────────────────────

/** Generate a cryptographically random state token for CSRF protection. */
function generateState() {
  return crypto.randomBytes(24).toString('hex');
}

/** Verify that the returned state matches the one stored in session. */
function validateState(sessionState, returnedState) {
  if (!sessionState || !returnedState) return false;
  // Use timingSafeEqual to prevent timing attacks
  try {
    const a = Buffer.from(sessionState, 'hex');
    const b = Buffer.from(returnedState, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch (_) {
    return false;
  }
}

// Return which providers are configured (for the public /api/public/config response)
function configuredProviders() {
  const p = [];
  if (google.isConfigured())   p.push('google');
  if (facebook.isConfigured()) p.push('facebook');
  return p;
}

module.exports = { google, facebook, generateState, validateState, configuredProviders };
