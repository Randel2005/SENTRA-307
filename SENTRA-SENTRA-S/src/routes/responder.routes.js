'use strict';

/**
 * src/routes/responder.routes.js
 * SysAdmin-only CRUD for external safety responders (contact records, not users).
 *
 * GET    /api/responders          — list (active_only=true query param)
 * POST   /api/responders          — create
 * PATCH  /api/responders/:id      — update name/email/phone/is_active
 * DELETE — not supported (deactivate instead)
 */

const express = require('express');
const db      = require('../repositories/db');
const authMiddleware        = require('../middleware/auth');
const { requirePermission } = require('../middleware/rbac');
const { log: auditLog }     = require('../services/audit.service');

const router = express.Router();

function clean(v, max) {
  return String(v === null || v === undefined ? '' : v).trim().slice(0, max || 255);
}

// GET /api/responders
router.get('/', authMiddleware, requirePermission('manage_accounts'), (req, res) => {
  const activeOnly = req.query.active_only === 'true';
  const rows = db.prepare(`
    SELECT id, full_name, email, phone, is_active, created_at, updated_at
    FROM responders
    ${activeOnly ? 'WHERE is_active = 1' : ''}
    ORDER BY full_name ASC
  `).all();
  return res.json({ data: rows });
});

// POST /api/responders
router.post('/', authMiddleware, requirePermission('manage_accounts'), (req, res) => {
  const { full_name, email, phone } = req.body;
  if (!full_name || !email) {
    return res.status(400).json({ error: 'full_name and email are required.' });
  }
  const name  = clean(full_name, 200);
  const mail  = clean(email, 254).toLowerCase();
  const ph    = phone ? clean(phone, 50) : null;

  if (!mail.includes('@')) {
    return res.status(400).json({ error: 'Invalid email address.' });
  }
  const existing = db.prepare('SELECT id FROM responders WHERE email = ?').get(mail);
  if (existing) {
    return res.status(409).json({ error: 'A responder with this email already exists.' });
  }

  const result = db.prepare(`
    INSERT INTO responders (full_name, email, phone, is_active, created_by)
    VALUES (?, ?, ?, 1, ?)
  `).run(name, mail, ph, req.user.id);

  auditLog({
    actorId: req.user.id, actorName: req.user.full_name, actorRole: req.user.role,
    actionType: 'RESPONDER_CREATED', targetTable: 'responders', targetId: result.lastInsertRowid,
    newValues: { full_name: name, email: mail }, ipAddress: req.ip,
  });

  return res.status(201).json(db.prepare('SELECT * FROM responders WHERE id = ?').get(result.lastInsertRowid));
});

// PATCH /api/responders/:id
router.patch('/:id', authMiddleware, requirePermission('manage_accounts'), (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid responder ID.' });

  const responder = db.prepare('SELECT * FROM responders WHERE id = ?').get(id);
  if (!responder) return res.status(404).json({ error: 'Responder not found.' });

  const full_name = req.body.full_name !== undefined ? clean(req.body.full_name, 200) : responder.full_name;
  const email     = req.body.email     !== undefined ? clean(req.body.email, 254).toLowerCase() : responder.email;
  const phone     = req.body.phone     !== undefined ? (req.body.phone ? clean(req.body.phone, 50) : null) : responder.phone;
  const is_active = req.body.is_active !== undefined
    ? (req.body.is_active === true || req.body.is_active === 1 ? 1 : 0)
    : responder.is_active;

  if (!email.includes('@')) {
    return res.status(400).json({ error: 'Invalid email address.' });
  }
  if (email !== responder.email) {
    const dup = db.prepare('SELECT id FROM responders WHERE email = ? AND id != ?').get(email, id);
    if (dup) return res.status(409).json({ error: 'Another responder already has this email.' });
  }

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE responders SET full_name=?, email=?, phone=?, is_active=?, updated_at=? WHERE id=?
  `).run(full_name, email, phone, is_active, now, id);

  auditLog({
    actorId: req.user.id, actorName: req.user.full_name, actorRole: req.user.role,
    actionType: 'RESPONDER_UPDATED', targetTable: 'responders', targetId: id,
    oldValues: { full_name: responder.full_name, email: responder.email, is_active: responder.is_active },
    newValues: { full_name, email, is_active }, ipAddress: req.ip,
  });

  return res.json(db.prepare('SELECT * FROM responders WHERE id = ?').get(id));
});

module.exports = router;
