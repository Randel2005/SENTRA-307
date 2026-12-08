'use strict';
/**
 * src/routes/floorplan.routes.js
 *
 * GET /api/floorplans/:floor  — returns the sanitized SVG for a floor.
 *   :floor  ground | 2 | 3 | 4 | 5 | 6
 *
 * GET /api/incidents/live-board  — IDLE-EXEMPT live status per floor/room.
 *   Returns active (non-archived, non-closed) incidents grouped by floor,
 *   with status, reference_number, category, severity, verification.
 *   Respects is_restricted and role-based visibility.
 *   This path is added to IDLE_EXEMPT_PATHS in auth.js so polling never
 *   extends the idle session.
 */

const express  = require('express');
const fs       = require('fs');
const path     = require('path');
const authMiddleware = require('../middleware/auth');
const { requirePermission } = require('../middleware/rbac');
const db = require('../repositories/db');

const router = express.Router();

// Allowed floors and their SVG filenames (all in public/)
const FLOOR_FILES = {
  ground: 'floor_ground.svg',
  '2':    'floor_2.svg',
  '3':    'floor_3.svg',
  '4':    'floor_4.svg',
  '5':    'floor_5.svg',
  '6':    'floor_6.svg',
};

const FLOOR_LABELS = {
  ground: 'Ground Floor',
  '2':    '2nd Floor',
  '3':    '3rd Floor',
  '4':    '4th Floor',
  '5':    '5th Floor',
  '6':    '6th Floor',
};

const PUBLIC_DIR = path.resolve(__dirname, '..', '..', 'public');

/**
 * Sanitize SVG:
 *  - Remove <script> elements
 *  - Remove <foreignObject> elements
 *  - Strip on* event attributes
 *  - Strip javascript: href/xlink:href values
 * This is a minimal string-based pass. The CSP (scriptSrc 'self') provides
 * defense-in-depth even if something slips through.
 */
function sanitizeSvg(svgText) {
  return svgText
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\s+on\w+\s*=\s*(['"])[^'"]*\1/gi, '')
    .replace(/\s+on\w+\s*=\s*[^\s>]*/gi, '')
    .replace(/(href|xlink:href)\s*=\s*(['"])javascript:[^'"]*\2/gi, '');
}

/**
 * Reads one floor's plan. Returns { status, body }: 200 with
 * { floor, label, svg } (sanitized), or an error status with { error }.
 * Shared by this route and the landing page's GET /api/public/floorplans/:floor.
 */
function readFloorPlan(floorParam) {
  const floor = String(floorParam).toLowerCase();
  const filename = Object.prototype.hasOwnProperty.call(FLOOR_FILES, floor) ? FLOOR_FILES[floor] : null;
  if (!filename) {
    return { status: 404, body: { error: `No floor plan for floor "${floor}". Valid: ${Object.keys(FLOOR_FILES).join(', ')}.` } };
  }

  const filepath = path.join(PUBLIC_DIR, filename);
  if (!fs.existsSync(filepath)) {
    return { status: 404, body: { error: 'Floor plan file not found on server.' } };
  }

  let svgText;
  try {
    svgText = fs.readFileSync(filepath, 'utf8');
  } catch (_) {
    return { status: 500, body: { error: 'Could not read floor plan.' } };
  }

  return { status: 200, body: { floor, label: FLOOR_LABELS[floor], svg: sanitizeSvg(svgText) } };
}

// ── GET /api/floorplans/:floor ─────────────────────────────────────────────
router.get('/:floor', authMiddleware, (req, res) => {
  const { status, body } = readFloorPlan(req.params.floor);
  return res.status(status).json(body);
});

module.exports = router;
module.exports.FLOOR_LABELS  = FLOOR_LABELS;
module.exports.FLOOR_FILES   = FLOOR_FILES;
module.exports.readFloorPlan = readFloorPlan;
