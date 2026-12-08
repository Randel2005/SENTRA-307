'use strict';

const express = require('express');

const authMiddleware         = require('../middleware/auth');
const { requirePermission }  = require('../middleware/rbac');
const { log: auditLog }      = require('../services/audit.service');
const incidentSvc            = require('../services/incident.service');
const workflow               = require('../services/incident-workflow.service');
const notificationSvc        = require('../services/notification.service');
const { getSetting }         = require('../services/settings.service');
const db                     = require('../repositories/db');
const { parseIncidentInput, incidentRecord } = require('../utils/incident-input');

const router = express.Router();

const emailSvc = require('../services/email.service');

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Returns today's date string (YYYY-MM-DD) in the configured school timezone.
 * Uses Intl.DateTimeFormat (built-in, no external dep).
 */
function todayInSchoolTz() {
  const tz = getSetting('school_timezone') || 'Asia/Manila';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date());
    const y = parts.find(p => p.type === 'year').value;
    const m = parts.find(p => p.type === 'month').value;
    const d = parts.find(p => p.type === 'day').value;
    return `${y}-${m}-${d}`;
  } catch (_) {
    return new Date().toISOString().slice(0, 10);
  }
}

/**
 * Returns the calendar year (number) in the configured school timezone.
 */
function yearInSchoolTz() {
  const tz = getSetting('school_timezone') || 'Asia/Manila';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric',
    }).formatToParts(new Date());
    return parseInt(parts.find(p => p.type === 'year').value, 10);
  } catch (_) {
    return new Date().getFullYear();
  }
}

// Reporter roles allowed to submit incidents.
const REPORTER_ROLES = ['sysadmin', 'schoolhead', 'teacher', 'guidance', 'student'];

// ── POST /api/incidents ───────────────────────────────────────────────────────
router.post(
  '/',
  authMiddleware,
  requirePermission('submit_incident'),
  (req, res) => {
    const { role } = req.user;

    // Students only allowed when flag is ON
    if (role === 'student') {
      const flag = getSetting('student_feature_enabled');
      if (!flag || flag === '0') {
        return res.status(403).json({ error: 'Student incident submission is not enabled.' });
      }
    }

    // Category, date/time, location (On Campus: description, floor plan room,
    // campus location; Off Campus: address, optional map pin) — see incident-input.js
    const parsed = parseIncidentInput(req.body, { today: todayInSchoolTz() });
    if (parsed.error) return res.status(parsed.status).json({ error: parsed.error });
    const input = parsed.value;

    // Validate parties (students only allowed to submit free-text parties)
    const { parties } = req.body;
    const partiesArr = Array.isArray(parties) ? parties : [];
    for (const p of partiesArr) {
      if (role === 'student' && p.student_id) {
        return res.status(400).json({ error: 'Student reporters may not link other student records as parties.' });
      }
    }

    // Generate reference number
    const year      = yearInSchoolTz();
    const refNumber = incidentSvc.generateRefNumber(year);

    // Insert incident
    const result = incidentSvc.create({
      ...incidentRecord(input),
      reference_number: refNumber,
      reporter_id:      req.user.id,
    });

    const incidentId = result.lastInsertRowid;

    // Insert involved parties
    for (const p of partiesArr) {
      if (p.student_id || p.party_text) {
        incidentSvc.addParty({
          incident_id: incidentId,
          student_id:  p.student_id  ? parseInt(p.student_id, 10) : null,
          party_text:  p.party_text  ? String(p.party_text).trim() : null,
        });
      }
    }

    // Timeline: Submitted entry
    incidentSvc.addTimelineEntry({
      incident_id: incidentId,
      actor_id:    req.user.id,
      entry_type:  'Submitted',
      description: `Incident submitted by ${req.user.full_name}.`,
      new_status:  'Submitted',
    });

    // Human-readable location for the notification
    const locationLabel = input.location_label;

    // Notifications to SysAdmin and SchHead
    notificationSvc.createForRole('sysadmin', {
      type:    'Pending Incident',
      title:   `New Incident: ${refNumber}`,
      message: `New incident reported at ${locationLabel} by ${req.user.full_name}.`,
      link:    notificationSvc.incidentLink(incidentId),
    });
    notificationSvc.createForRole('schoolhead', {
      type:    'Pending Incident',
      title:   `New Incident: ${refNumber}`,
      message: `New incident reported at ${locationLabel} by ${req.user.full_name}.`,
      link:    notificationSvc.incidentLink(incidentId),
    });

    // Audit log
    auditLog({
      actorId:     req.user.id,
      actorName:   req.user.full_name,
      actorRole:   req.user.role,
      actionType:  'INCIDENT_SUBMITTED',
      targetTable: 'incidents',
      targetId:    incidentId,
      newValues:   { reference_number: refNumber, category_id: input.category_id, incident_date: input.incident_date, status: 'Submitted' },
      ipAddress:   req.ip,
    });

    // Return result — students see only ref + status
    if (role === 'student') {
      return res.status(201).json({
        reference_number: refNumber,
        status: 'Submitted',
      });
    }

    return res.status(201).json(incidentSvc.findById(incidentId));
  }
);

// ── GET /api/incidents/archived ───────────────────────────────────────────────
// MUST be before /:id
// ── GET /api/incidents/assignable-users ───────────────────────────────────────
// For the Assign picker (T-24B). MUST be before /:id.
router.get('/assignable-users', authMiddleware, requirePermission('assign_incidents'), (req, res) => {
  return res.json({ data: incidentSvc.listAssignableUsers() });
});

router.get('/archived', authMiddleware, requirePermission('archive_incidents'), (req, res) => {
  if (req.user.role !== 'sysadmin') {
    return res.status(403).json({ error: 'Forbidden.' });
  }
  const rows = db.prepare(`
    SELECT i.*,
           c.name  AS category_name,
           cl.name AS campus_location_name,
           u.full_name AS reporter_name
    FROM   incidents i
    JOIN   incident_categories  c  ON c.id  = i.category_id
    LEFT JOIN campus_locations  cl ON cl.id = i.campus_location_id
    JOIN   users                u  ON u.id  = i.reporter_id
    WHERE  i.is_archived = 1
    ORDER  BY i.updated_at DESC
  `).all();
  return res.json({ data: rows });
});

// ── GET /api/incidents ────────────────────────────────────────────────────────
router.get('/', authMiddleware, requirePermission('submit_incident'), (req, res) => {
  const { status, category, from, to, reporter } = req.query;

  // Students only allowed when flag is ON
  if (req.user.role === 'student') {
    const flag = getSetting('student_feature_enabled');
    if (!flag || flag === '0') {
      return res.status(403).json({ error: 'Forbidden.' });
    }
  }

  const rows = incidentSvc.list({
    userId:      req.user.id,
    role:        req.user.role,
    status:      status || undefined,
    category_id: category ? parseInt(category, 10) : undefined,
    from:        from     || undefined,
    to:          to       || undefined,
    reporter:    reporter ? parseInt(reporter, 10) : undefined,
  });

  return res.json({ data: rows });
});

// ── GET /api/incidents/:id ────────────────────────────────────────────────────
router.get('/:id', authMiddleware, requirePermission('submit_incident'), (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id || isNaN(id)) {
    return res.status(400).json({ error: 'Invalid incident ID.' });
  }

  const incident = incidentSvc.findById(id);
  if (!incident) {
    return res.status(404).json({ error: 'Incident not found.' });
  }

  // Archived / restricted / role-scoped visibility (shared with attachment routes)
  if (!incidentSvc.canUserView(req.user, incident)) {
    return res.status(403).json({ error: 'Forbidden.' });
  }
  const { role } = req.user;

  // Build full detail response
  const parties     = incidentSvc.getParties(id);
  const attachments = incidentSvc.getAttachments(id);
  const timeline    = incidentSvc.getTimeline(id);

  // Students receive a trimmed response
  if (role === 'student') {
    return res.json({
      reference_number: incident.reference_number,
      category_name:    incident.category_name,
      incident_date:    incident.incident_date,
      status:           incident.status,
      created_at:       incident.created_at,
    });
  }

  const assignments = incidentSvc.getAssignments(id);

  return res.json({ ...incident, parties, attachments, timeline, assignments });
});

// ── Review and response workflow (T-22 onward) ───────────────────────────────

/**
 * Wraps a workflow action: loads the incident, applies the same visibility
 * rule as GET /:id, runs the action, and replies with the updated incident.
 * The action writes its own timeline entry and audit log.
 */
function workflowRoute(action) {
  return (req, res) => {
    if (!/^[1-9]\d{0,9}$/.test(req.params.id)) {
      return res.status(400).json({ error: 'Invalid incident ID.' });
    }
    const id = parseInt(req.params.id, 10);
    const incident = incidentSvc.findById(id);
    if (!incident) return res.status(404).json({ error: 'Incident not found.' });
    if (!incidentSvc.canUserView(req.user, incident)) {
      return res.status(403).json({ error: 'Forbidden.' });
    }

    let result;
    try {
      result = action({ user: req.user, ip: req.ip }, incident, req.body || {});
    } catch (err) {
      if (err instanceof workflow.WorkflowError) {
        return res.status(err.status).json({ error: err.message });
      }
      throw err;
    }
    if (result && result.response) {
      return res.status(result.response.status).json(result.response.body);
    }
    return res.json(incidentSvc.findById(id));
  };
}

// PATCH /api/incidents/:id/classify  { severity }
router.patch('/:id/classify', authMiddleware, requirePermission('manage_incidents'),
  workflowRoute(workflow.classify));

// PATCH /api/incidents/:id/status  { status, resolution_summary? }
// Per-transition role and permission checks live in the workflow service.
router.patch('/:id/status', authMiddleware, workflowRoute(workflow.changeStatus));

// PATCH /api/incidents/:id/restrict  { is_restricted }
router.patch('/:id/restrict', authMiddleware, requirePermission('manage_incidents'),
  workflowRoute(workflow.setRestricted));

// PATCH /api/incidents/:id/archive  { confirmed? }  — confirmed: true needed unless Closed
router.patch('/:id/archive', authMiddleware, requirePermission('archive_incidents'),
  workflowRoute(workflow.archive));

// PATCH /api/incidents/:id/restore
router.patch('/:id/restore', authMiddleware, requirePermission('archive_incidents'),
  workflowRoute(workflow.restore));

// POST /api/incidents/:id/assign  { user_ids: [...] }  — School Head only
router.post('/:id/assign', authMiddleware, requirePermission('assign_incidents'),
  workflowRoute(workflow.assign));

// POST /api/incidents/:id/acknowledge  — assigned user only
router.post('/:id/acknowledge', authMiddleware, requirePermission('respond_incidents'),
  workflowRoute(workflow.acknowledge));

// POST /api/incidents/:id/actions  { description, follow_up_date? }  — assigned users or School Head
router.post('/:id/actions', authMiddleware, requirePermission('respond_incidents'),
  workflowRoute(workflow.addAction));

// GET /api/incidents/:id/timeline — same visibility as the detail view; not for students
router.get('/:id/timeline', authMiddleware, requirePermission('submit_incident'), (req, res) => {
  if (!/^[1-9]\d{0,9}$/.test(req.params.id)) {
    return res.status(400).json({ error: 'Invalid incident ID.' });
  }
  const id = parseInt(req.params.id, 10);
  const incident = incidentSvc.findById(id);
  if (!incident) return res.status(404).json({ error: 'Incident not found.' });
  if (req.user.role === 'student' || !incidentSvc.canUserView(req.user, incident)) {
    return res.status(403).json({ error: 'Forbidden.' });
  }
  return res.json({ data: incidentSvc.getTimeline(id) });
});

// PATCH /api/incidents/:id/verify  { verification: 'Verified'|'Not Verified', reason? }
// SysAdmin or SchoolHead only. Can only be done once the incident is Under Review or later
// (i.e. severity has been set). Not Verified closes the report with a reason.
router.patch('/:id/verify', authMiddleware, requirePermission('manage_incidents'), (req, res) => {
  if (!/^[1-9]\d{0,9}$/.test(req.params.id)) {
    return res.status(400).json({ error: 'Invalid incident ID.' });
  }
  const id = parseInt(req.params.id, 10);
  const incident = incidentSvc.findById(id);
  if (!incident) return res.status(404).json({ error: 'Incident not found.' });
  if (!incidentSvc.canUserView(req.user, incident)) return res.status(403).json({ error: 'Forbidden.' });

  if (req.user.role !== 'sysadmin' && req.user.role !== 'schoolhead') {
    return res.status(403).json({ error: 'Only the System Administrator or School Head can verify incidents.' });
  }
  if (incident.is_archived) return res.status(422).json({ error: 'This incident is archived.' });
  if (incident.status === 'Closed') return res.status(422).json({ error: 'This incident is already closed.' });
  if (incident.verification) {
    return res.status(422).json({ error: `This incident has already been verified (${incident.verification}).` });
  }

  const verification = req.body.verification;
  if (verification !== 'Verified' && verification !== 'Not Verified') {
    return res.status(400).json({ error: "verification must be 'Verified' or 'Not Verified'." });
  }

  const reason = String(req.body.reason || '').trim().slice(0, 2000);
  if (verification === 'Not Verified' && !reason) {
    return res.status(400).json({ error: 'A reason is required when marking an incident as Not Verified.' });
  }

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE incidents
    SET verification = ?, verification_reason = ?, verified_by = ?, verified_at = ?, updated_at = ?
    WHERE id = ?
  `).run(verification, reason || null, req.user.id, now, now, id);

  const desc = verification === 'Verified'
    ? `Marked as Verified by ${req.user.full_name}.`
    : `Marked as Not Verified by ${req.user.full_name}. Reason: ${reason}`;

  incidentSvc.addTimelineEntry({
    incident_id: id,
    actor_id:    req.user.id,
    entry_type:  'Verification',
    description: desc,
  });

  // Notify reporter that the report was reviewed (both paths)
  notificationSvc.create({
    userId:  incident.reporter_id,
    type:    'Pending Incident',
    title:   `Incident ${incident.reference_number} Reviewed`,
    message: verification === 'Verified'
      ? `Your incident report (${incident.reference_number}) has been verified and is being actioned.`
      : `Your incident report (${incident.reference_number}) was reviewed and marked as Not Verified. Reason: ${reason}`,
    link: notificationSvc.incidentLink(id),
  });

  auditLog({
    actorId: req.user.id, actorName: req.user.full_name, actorRole: req.user.role,
    actionType: 'INCIDENT_VERIFIED', targetTable: 'incidents', targetId: id,
    newValues: { verification, verification_reason: reason || null },
    ipAddress: req.ip,
  });

  return res.json(incidentSvc.findById(id));
});

// POST /api/incidents/:id/dispatch  { responder_ids: [...] }
// SysAdmin or SchoolHead. Incident must be Verified with severity set.
// Sends an email to each selected responder and logs the result.
router.post('/:id/dispatch', authMiddleware, requirePermission('manage_incidents'), async (req, res) => {
  if (!/^[1-9]\d{0,9}$/.test(req.params.id)) {
    return res.status(400).json({ error: 'Invalid incident ID.' });
  }
  const id = parseInt(req.params.id, 10);
  const incident = incidentSvc.findById(id);
  if (!incident) return res.status(404).json({ error: 'Incident not found.' });
  if (!incidentSvc.canUserView(req.user, incident)) return res.status(403).json({ error: 'Forbidden.' });

  if (req.user.role !== 'sysadmin' && req.user.role !== 'schoolhead') {
    return res.status(403).json({ error: 'Only the System Administrator or School Head can dispatch responders.' });
  }
  if (incident.is_archived) return res.status(422).json({ error: 'This incident is archived.' });
  if (incident.status === 'Closed') return res.status(422).json({ error: 'Cannot dispatch a closed incident.' });
  if (incident.verification !== 'Verified') {
    return res.status(422).json({ error: 'The incident must be Verified before dispatching responders.' });
  }
  if (!incident.severity) {
    return res.status(422).json({ error: 'Severity must be set before dispatching responders.' });
  }

  const rawIds = req.body.responder_ids;
  if (!Array.isArray(rawIds) || !rawIds.length) {
    return res.status(400).json({ error: 'responder_ids must be a non-empty array.' });
  }
  const ids = [...new Set(rawIds.map(Number))].filter(n => Number.isInteger(n) && n > 0);
  if (!ids.length) return res.status(400).json({ error: 'Invalid responder IDs.' });

  const responders = db.prepare(
    `SELECT * FROM responders WHERE id IN (${ids.map(() => '?').join(',')}) AND is_active = 1`
  ).all(...ids);

  if (!responders.length) {
    return res.status(422).json({ error: 'No active responders found with the provided IDs.' });
  }

  const emailConfigured = emailSvc.isConfigured() || emailSvc.isMocked();
  const results = [];

  for (const responder of responders) {
    // Insert dispatch row
    const dispRow = db.prepare(`
      INSERT INTO incident_dispatches (incident_id, responder_id, dispatched_by, email_status)
      VALUES (?, ?, ?, 'pending')
    `).run(id, responder.id, req.user.id);
    const dispatchId = dispRow.lastInsertRowid;

    let emailStatus = 'pending';
    let emailError  = null;
    let messageId   = null;

    if (!emailConfigured) {
      emailStatus = 'skipped';
      emailError  = 'SMTP not configured. Set EMAIL_USER and EMAIL_APP_PASSWORD in .env.';
    } else {
      const result = await emailSvc.sendDispatch({
        to:              responder.email,
        responderName:   responder.full_name,
        referenceNumber: incident.reference_number,
        category:        incident.category_name,
        severity:        incident.severity,
        incidentDate:    incident.incident_date,
        incidentTime:    incident.incident_time,
        locationText:    incident.location_type === 'Off Campus'
                           ? (incident.place_text || incident.location_text)
                           : incident.location_text,
        description:     incident.description,
      });
      if (result.ok) {
        emailStatus = 'sent';
        messageId   = result.messageId || null;
      } else if (result.skipped) {
        emailStatus = 'skipped';
        emailError  = result.error;
      } else {
        emailStatus = 'failed';
        emailError  = result.error || 'Unknown error';
      }
    }

    db.prepare(`
      UPDATE incident_dispatches
      SET email_status = ?, email_error = ?, dispatched_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
      WHERE id = ?
    `).run(emailStatus, emailError, dispatchId);

    // Timeline entry
    const dispDesc = emailStatus === 'sent'
      ? `Dispatch email sent to ${responder.full_name} (${responder.email}).`
      : emailStatus === 'skipped'
        ? `Dispatch recorded for ${responder.full_name} (${responder.email}). Email not sent — SMTP not configured.`
        : `Dispatch email to ${responder.full_name} (${responder.email}) failed: ${emailError}`;

    incidentSvc.addTimelineEntry({
      incident_id: id,
      actor_id:    req.user.id,
      entry_type:  'Dispatch',
      description: dispDesc,
    });

    auditLog({
      actorId: req.user.id, actorName: req.user.full_name, actorRole: req.user.role,
      actionType: 'INCIDENT_DISPATCHED', targetTable: 'incident_dispatches', targetId: dispatchId,
      newValues: { responder_id: responder.id, responder_email: responder.email, email_status: emailStatus },
      ipAddress: req.ip,
    });

    results.push({
      dispatch_id:   dispatchId,
      responder_id:  responder.id,
      responder_name: responder.full_name,
      email:         responder.email,
      email_status:  emailStatus,
      email_error:   emailError,
    });
  }

  return res.status(201).json({ dispatched: results });
});

// GET /api/incidents/:id/dispatches — list dispatch records for an incident
router.get('/:id/dispatches', authMiddleware, requirePermission('manage_incidents'), (req, res) => {
  if (!/^[1-9]\d{0,9}$/.test(req.params.id)) {
    return res.status(400).json({ error: 'Invalid incident ID.' });
  }
  const id = parseInt(req.params.id, 10);
  const incident = incidentSvc.findById(id);
  if (!incident) return res.status(404).json({ error: 'Incident not found.' });
  if (!incidentSvc.canUserView(req.user, incident)) return res.status(403).json({ error: 'Forbidden.' });

  const dispatches = db.prepare(`
    SELECT d.id, d.responder_id, r.full_name AS responder_name, r.email,
           d.dispatched_by, u.full_name AS dispatched_by_name,
           d.dispatched_at, d.email_status, d.email_error, d.retry_of
    FROM incident_dispatches d
    JOIN responders r ON r.id = d.responder_id
    JOIN users u ON u.id = d.dispatched_by
    WHERE d.incident_id = ?
    ORDER BY d.dispatched_at DESC
  `).all(id);
  return res.json({ data: dispatches });
});

module.exports = router;
