'use strict';

/**
 * src/routes/public-report.routes.js
 *
 * POST /api/public/report — accepts either:
 *   - application/json  (no files)
 *   - multipart/form-data  with field "data" (JSON string) + up to 3 "files"
 *
 * Read-only data the form needs:
 *   GET /api/public/categories
 *   GET /api/public/campus-locations
 *   GET /api/public/floorplans/:floor
 *   GET /api/public/response-area
 *   GET /api/public/response-area/place
 */

const express   = require('express');
const multer    = require('multer');
const crypto    = require('crypto');
const rateLimit = require('express-rate-limit');
const db        = require('../repositories/db');
const incidentSvc  = require('../services/incident.service');
const notifSvc     = require('../services/notification.service');
const { log: auditLog } = require('../services/audit.service');
const { getSetting }    = require('../services/settings.service');
const { parseIncidentInput, incidentRecord } = require('../utils/incident-input');
const { readFloorPlan } = require('./floorplan.routes');
const responseArea = require('../utils/response-area');
const pinAddress   = require('../utils/pin-address');
const attachmentSvc = require('../services/attachment.service');

const router = express.Router();

const MAX_PARTIES    = 20;
const MAX_PARTY_TEXT = 200;
const MAX_NAME       = 100;

// ── Multer for public file uploads (up to 3 files, field name "files") ───────
const ACCEPTED_TYPES = {
  'image/jpeg':      { ext: '.jpg' },
  'image/png':       { ext: '.png' },
  'application/pdf': { ext: '.pdf' },
};

const publicUpload = multer({
  storage: multer.diskStorage({
    destination: attachmentSvc.UPLOAD_DIR,
    filename: (req, file, cb) => {
      const ext = ACCEPTED_TYPES[file.mimetype] ? ACCEPTED_TYPES[file.mimetype].ext : '.bin';
      cb(null, crypto.randomUUID() + ext);
    },
  }),
  limits: {
    fileSize: attachmentSvc.MAX_FILE_BYTES,
    files: attachmentSvc.MAX_PER_INCIDENT,
    fields: 5,
    parts: 20,
  },
  defParamCharset: 'utf8',
  fileFilter: (req, file, cb) => {
    if (!ACCEPTED_TYPES[file.mimetype]) {
      return cb(new multer.MulterError('LIMIT_UNEXPECTED_FILE', file.fieldname));
    }
    cb(null, true);
  },
}).fields([
  { name: 'files', maxCount: attachmentSvc.MAX_PER_INCIDENT },
  { name: 'data',  maxCount: 1 },
]);

/** Middleware: parse multipart OR fall through for JSON bodies. */
function parsePublicBody(req, res, next) {
  const ct = req.headers['content-type'] || '';
  if (!ct.includes('multipart/form-data')) return next();
  publicUpload(req, res, (err) => {
    if (err) {
      ((req.files && req.files.files) || []).forEach(f => attachmentSvc.removeTemp(f));
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') return res.status(422).json({ error: attachmentSvc.MSG_SIZE });
        return res.status(400).json({ error: 'Invalid upload.' });
      }
      return res.status(400).json({ error: 'Invalid upload request.' });
    }
    if (req.body && req.body.data) {
      try { req.body = JSON.parse(req.body.data); }
      catch (_) { return res.status(400).json({ error: 'Invalid form data.' }); }
    }
    next();
  });
}

const reportLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  skipFailedRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many reports submitted from this address. Please try again later.' },
});

const readLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please try again later.' },
});

function todayInSchoolTz() {
  const tz = getSetting('school_timezone') || 'Asia/Manila';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date());
    return `${parts.find(p => p.type === 'year').value}-${parts.find(p => p.type === 'month').value}-${parts.find(p => p.type === 'day').value}`;
  } catch (_) { return new Date().toISOString().slice(0, 10); }
}

function yearInSchoolTz() {
  try {
    const tz = getSetting('school_timezone') || 'Asia/Manila';
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric' }).formatToParts(new Date());
    return parseInt(parts.find(p => p.type === 'year').value, 10);
  } catch (_) { return new Date().getFullYear(); }
}

// ── Read-only form data ───────────────────────────────────────────────────────
router.get('/categories', readLimiter, (req, res) => {
  const data = db.prepare('SELECT id, name FROM incident_categories WHERE is_active = 1 ORDER BY name ASC').all();
  return res.json({ data });
});

router.get('/campus-locations', readLimiter, (req, res) => {
  const data = db.prepare(`
    SELECT id, name, floor_label FROM campus_locations
    WHERE is_active = 1
    ORDER BY name ASC
  `).all();
  return res.json({ data });
});

router.get('/floorplans/:floor', readLimiter, (req, res) => {
  const { status, body } = readFloorPlan(req.params.floor);
  return res.status(status).json(body);
});

router.get('/response-area', readLimiter, (req, res) => {
  return res.json(responseArea.describe());
});

router.get('/response-area/place', readLimiter, (req, res) => {
  let pt;
  try {
    pt = responseArea.parsePoint(req.query.lat, req.query.lng);
  } catch (_) {
    return res.status(400).json({ error: 'lat and lng must be a valid latitude and longitude.' });
  }
  return res.json({ ...pinAddress.describePoint(pt.lat, pt.lng), ...responseArea.classify(pt.lat, pt.lng) });
});

// ── POST /api/public/report ───────────────────────────────────────────────────
router.post('/report', reportLimiter, parsePublicBody, (req, res) => {
  const body = req.body || {};
  const uploadedFiles = (req.files && req.files.files) || [];
  const cleanup = () => uploadedFiles.forEach(f => attachmentSvc.removeTemp(f));

  const parsed = parseIncidentInput(body, { today: todayInSchoolTz() });
  if (parsed.error) { cleanup(); return res.status(parsed.status).json({ error: parsed.error }); }
  const input = parsed.value;

  const rawParties = body.parties == null ? [] : body.parties;
  if (!Array.isArray(rawParties)) { cleanup(); return res.status(400).json({ error: 'parties must be a list.' }); }
  if (rawParties.length > MAX_PARTIES) { cleanup(); return res.status(400).json({ error: `At most ${MAX_PARTIES} involved parties.` }); }

  const parties = [];
  for (const p of rawParties) {
    if (p && p.student_id) { cleanup(); return res.status(400).json({ error: 'Public reports may not link student records.' }); }
    const text = p && p.party_text ? String(p.party_text).trim() : '';
    if (text.length > MAX_PARTY_TEXT) { cleanup(); return res.status(400).json({ error: `Each involved party must be at most ${MAX_PARTY_TEXT} characters.` }); }
    if (text) parties.push(text);
  }

  for (const f of uploadedFiles) {
    if (!attachmentSvc.hasValidSignature(f.path, f.mimetype)) {
      cleanup(); return res.status(422).json({ error: attachmentSvc.MSG_TYPE });
    }
  }

  const sysadmin = db.prepare(`
    SELECT id FROM users WHERE role_id = (SELECT id FROM roles WHERE name = 'sysadmin') ORDER BY id LIMIT 1
  `).get();
  if (!sysadmin) { cleanup(); return res.status(500).json({ error: 'Server configuration error.' }); }

  const refNumber = incidentSvc.generateRefNumber(yearInSchoolTz());
  const cleanName = body.reporter_name ? String(body.reporter_name).trim().slice(0, MAX_NAME) || null : null;

  const result = incidentSvc.create({
    ...incidentRecord(input),
    reference_number:     refNumber,
    reporter_id:          sysadmin.id,
    is_public_report:     1,
    public_reporter_name: cleanName,
  });
  const incidentId = result.lastInsertRowid;

  for (const text of parties) {
    incidentSvc.addParty({ incident_id: incidentId, student_id: null, party_text: text });
  }

  const savedAttachments = [];
  for (const f of uploadedFiles) {
    const record = {
      incident_id:   incidentId,
      filename:      f.filename,
      original_name: attachmentSvc.sanitizeOriginalName(f.originalname),
      mime_type:     f.mimetype,
      size_bytes:    f.size,
      uploaded_by:   sysadmin.id,
    };
    const attId = attachmentSvc.createWithinLimit(record);
    if (attId) {
      savedAttachments.push({ id: attId, name: record.original_name });
    } else {
      attachmentSvc.removeTemp(f);
    }
  }

  const attNote = savedAttachments.length ? ` ${savedAttachments.length} attachment(s) included.` : '';
  incidentSvc.addTimelineEntry({
    incident_id: incidentId,
    actor_id:    sysadmin.id,
    entry_type:  'Submitted',
    description: (cleanName
      ? `Public report submitted by ${cleanName} from the landing page.`
      : 'Anonymous public report submitted from the landing page.') + attNote,
    new_status: 'Submitted',
  });

  const from = cleanName ? `from ${cleanName}` : 'from an anonymous reporter';
  const notice = {
    type:    'Pending Incident',
    title:   `Public Report: ${refNumber}`,
    message: `New public report at ${input.location_label} ${from} (landing page).${attNote}`,
    link:    notifSvc.incidentLink(incidentId),
  };
  notifSvc.createForRole('sysadmin', notice);
  notifSvc.createForRole('schoolhead', notice);

  auditLog({
    actorId: null, actorName: cleanName || 'Anonymous', actorRole: 'public',
    actionType: 'PUBLIC_INCIDENT_SUBMITTED',
    targetTable: 'incidents', targetId: incidentId,
    newValues: { reference_number: refNumber, category_id: input.category_id, incident_date: input.incident_date, attachments: savedAttachments.length },
    ipAddress: req.ip,
  });

  return res.status(201).json({
    message: 'Your report has been submitted. Keep your reference number for follow-up.',
    reference_number: refNumber,
    attachments: savedAttachments.length,
  });
});

module.exports = router;
