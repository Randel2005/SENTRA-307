'use strict';
/**
 * src/routes/response-area.routes.js
 *
 * GET /api/response-area — the off-campus response boundary (polygon, centre,
 * "near" distance) for the incident form's Off Campus map. Any signed-in user.
 *
 * GET /api/response-area/place?lat=..&lng=.. — what a dropped pin is near:
 * { address, street, landmark, zone, distance_m }. The form fills in the
 * address from it so the reporter does not have to type one.
 */

const express = require('express');
const authMiddleware = require('../middleware/auth');
const responseArea = require('../utils/response-area');
const pinAddress = require('../utils/pin-address');

const router = express.Router();

router.get('/', authMiddleware, (req, res) => {
  res.json(responseArea.describe());
});

router.get('/place', authMiddleware, (req, res) => {
  let pt;
  try {
    pt = responseArea.parsePoint(req.query.lat, req.query.lng);
  } catch (_) {
    return res.status(400).json({ error: 'lat and lng must be a valid latitude and longitude.' });
  }
  res.json({ ...pinAddress.describePoint(pt.lat, pt.lng), ...responseArea.classify(pt.lat, pt.lng) });
});

module.exports = router;
