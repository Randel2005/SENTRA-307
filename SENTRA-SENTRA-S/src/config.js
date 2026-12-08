'use strict';

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const PORT = parseInt(process.env.PORT, 10) || 3000;
const DB_PATH = process.env.DB_PATH || './db/sentra.db';
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true';
const SESSION_SECRET = process.env.SESSION_SECRET || 'change-me-in-production';

// OAuth 2.0 — social login
const GOOGLE_CLIENT_ID     = process.env.GOOGLE_CLIENT_ID     || '';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const FACEBOOK_APP_ID      = process.env.FACEBOOK_APP_ID      || '';
const FACEBOOK_APP_SECRET  = process.env.FACEBOOK_APP_SECRET  || '';
const OAUTH_CALLBACK_BASE  = (process.env.OAUTH_CALLBACK_BASE_URL || 'http://localhost:3001').replace(/\/$/, '');

module.exports = {
  PORT, DB_PATH, COOKIE_SECURE, SESSION_SECRET,
  GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET,
  FACEBOOK_APP_ID, FACEBOOK_APP_SECRET,
  OAUTH_CALLBACK_BASE,
};
