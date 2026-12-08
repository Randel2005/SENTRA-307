'use strict';
/**
 * src/routes/page-links.routes.js
 *
 * Page links used in notifications.
 *
 * GET /incidents/:id — opens the incident on the signed-in user's own dashboard
 * (e.g. /dashboard-admin.html#incident=42, which shows Incident Reporting with
 * the incident's details open). Not signed in → the login page.
 *
 * Nothing about the incident is read here: the dashboard loads it through
 * /api/incidents/:id, which applies the usual access rules.
 */

const express = require('express');
const db = require('../repositories/db');
const { ROLE_HOME } = require('../utils/role-home');

const router = express.Router();

router.get('/incidents/:id', (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return next();
  const userId = req.session && req.session.userId;
  const user = userId && db.prepare(`
    SELECT r.name AS role FROM users u JOIN roles r ON r.id = u.role_id
    WHERE u.id = ? AND u.status = 'Active'
  `).get(userId);
  const home = user && ROLE_HOME[user.role];
  if (!home) return res.redirect('/login.html');
  res.redirect(`${home}#incident=${req.params.id}`);
});

module.exports = router;
