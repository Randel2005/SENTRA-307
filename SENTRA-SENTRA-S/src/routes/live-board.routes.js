'use strict';
/**
 * src/routes/live-board.routes.js
 *
 * GET /api/incidents/live-board
 *   Idle-exempt polling endpoint (registered in auth.js IDLE_EXEMPT_PATHS).
 *   Returns active (non-archived) incidents grouped by floor for the live board.
 *
 * Query params:
 *   floor         ground|2|3|4|5|6   (omit = all floors)
 *   include_history  true             (include Resolved/Closed, default false)
 *
 * Role rules (same as the main incident list):
 *   sysadmin, schoolhead : see all including restricted
 *   teacher, guidance    : only own or assigned; counts + refs only
 *   student              : not allowed
 *
 * Off-campus incidents (location_type = 'Off Campus') are returned in a
 * separate `off_campus` array, never on a floor.
 *
 * Not Verified incidents are excluded by default from non-admin roles.
 */

const express = require('express');
const authMiddleware = require('../middleware/auth');
const db = require('../repositories/db');

const router = express.Router();

const ADMIN_ROLES   = ['sysadmin', 'schoolhead'];
const LIMITED_ROLES = ['teacher', 'guidance'];

// Status → board marker state
function markerState(inc) {
  if (inc.status === 'Resolved' || inc.status === 'Closed') return 'resolved';
  if (inc.status === 'Submitted' && !inc.verification)      return 'new';
  if (inc.verification === 'Verified' && inc.dispatched_count > 0) return 'dispatched';
  return 'in_progress';
}

router.get('/', authMiddleware, (req, res) => {
  const { role, id: userId } = req.user;

  // Students not allowed on the board
  if (role === 'student') {
    return res.status(403).json({ error: 'Forbidden.' });
  }

  const floor          = req.query.floor || null;
  const includeHistory = req.query.include_history === 'true';

  // Build base conditions
  const conds  = ['i.is_archived = 0', "(i.location_type IS NULL OR i.location_type = 'On Campus')"];
  const params = [];

  if (!includeHistory) {
    conds.push("i.status NOT IN ('Resolved','Closed')");
  }

  if (!ADMIN_ROLES.includes(role)) {
    conds.push('i.is_restricted = 0');
  }

  if (LIMITED_ROLES.includes(role)) {
    conds.push(`(i.reporter_id = ? OR EXISTS (
      SELECT 1 FROM incident_assignments ia
      WHERE ia.incident_id = i.id AND ia.assigned_to = ? AND ia.is_active = 1
    ))`);
    params.push(userId, userId);
  }

  if (floor) {
    // Map floor key to label for matching
    const FLOOR_LABELS = { ground: 'Ground Floor', '2': '2nd Floor', '3': '3rd Floor', '4': '4th Floor', '5': '5th Floor', '6': '6th Floor' };
    const floorLabel = FLOOR_LABELS[floor];
    if (floorLabel) {
      conds.push('i.floor_label = ?');
      params.push(floorLabel);
    }
  }

  const where = 'WHERE ' + conds.join(' AND ');

  const rows = db.prepare(`
    SELECT i.id, i.reference_number, i.status, i.severity,
           i.floor_label, i.room_label, i.location_text,
           i.verification, i.created_at, i.incident_date, i.incident_time,
           i.is_public_report,
           c.name AS category_name,
           COALESCE(d.dispatched_count, 0) AS dispatched_count
    FROM incidents i
    JOIN incident_categories c ON c.id = i.category_id
    LEFT JOIN (
      SELECT incident_id, COUNT(*) AS dispatched_count
      FROM incident_dispatches
      WHERE email_status = 'sent'
      GROUP BY incident_id
    ) d ON d.incident_id = i.id
    ${where}
    ORDER BY i.created_at DESC
  `).all(...params);

  // For limited roles, strip description/reporter details
  const isLimited = LIMITED_ROLES.includes(role);

  const board = {};   // keyed by floor_label
  const offCampus = [];

  for (const row of rows) {
    const item = {
      id:               row.id,
      reference_number: row.reference_number,
      status:           row.status,
      severity:         row.severity,
      floor_label:      row.floor_label,
      room_label:       row.room_label,
      location_text:    row.location_text,
      verification:     row.verification,
      category_name:    row.category_name,
      incident_date:    row.incident_date,
      incident_time:    row.incident_time,
      created_at:       row.created_at,
      dispatched_count: row.dispatched_count,
      state:            markerState(row),
      is_public:        !!row.is_public_report,
    };

    if (!item.floor_label) {
      offCampus.push(item);
    } else {
      if (!board[item.floor_label]) board[item.floor_label] = [];
      board[item.floor_label].push(item);
    }
  }

  // Off-campus incidents (separate query, not filtered by floor)
  const offCampusConds  = ['i.is_archived = 0', "i.location_type = 'Off Campus'"];
  const offCampusParams = [];
  if (!includeHistory) offCampusConds.push("i.status NOT IN ('Resolved','Closed')");
  if (!ADMIN_ROLES.includes(role)) offCampusConds.push('i.is_restricted = 0');
  if (LIMITED_ROLES.includes(role)) {
    offCampusConds.push(`(i.reporter_id = ? OR EXISTS (SELECT 1 FROM incident_assignments ia WHERE ia.incident_id = i.id AND ia.assigned_to = ? AND ia.is_active = 1))`);
    offCampusParams.push(userId, userId);
  }

  const offCampusRows = db.prepare(`
    SELECT i.id, i.reference_number, i.status, i.severity,
           i.place_text, i.location_text, i.verification, i.created_at,
           c.name AS category_name
    FROM incidents i
    JOIN incident_categories c ON c.id = i.category_id
    WHERE ${offCampusConds.join(' AND ')}
    ORDER BY i.created_at DESC
  `).all(...offCampusParams);

  return res.json({
    board,
    off_campus: offCampusRows.map(r => ({
      id: r.id,
      reference_number: r.reference_number,
      status: r.status,
      severity: r.severity,
      address: r.place_text || r.location_text,
      verification: r.verification,
      category_name: r.category_name,
      created_at: r.created_at,
      state: markerState(r),
    })),
  });
});

module.exports = router;
