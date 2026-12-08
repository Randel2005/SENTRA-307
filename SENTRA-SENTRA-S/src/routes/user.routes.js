'use strict';

const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const db = require('../../src/repositories/db');
const authMiddleware = require('../middleware/auth');
const { requirePermission } = require('../middleware/rbac');
const { log: auditLog } = require('../services/audit.service');
const { create: createNotification, createForRole } = require('../services/notification.service');

const router = express.Router();

// ---------------------------------------------------------------------------
// Rate limiter: 5 signups per hour per IP
// ---------------------------------------------------------------------------
const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many signup attempts. Please try again later.' },
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const PASSWORD_POLICY = /^(?=.*[A-Z])(?=.*[a-z])(?=.*\d).{8,}$/;

const ALLOWED_ROLES = ['teacher', 'guidance', 'student', 'schoolhead'];

// Roles only the SysAdmin can create directly (staff accounts)
const ADMIN_CREATABLE_ROLES = ['teacher', 'guidance', 'schoolhead'];

function invalidateUserSessions(userId) {
  const sids = db
    .prepare('SELECT sid FROM user_sessions WHERE user_id = ?')
    .all(userId)
    .map(r => r.sid);

  if (sids.length > 0) {
    const ph = sids.map(() => '?').join(',');
    db.prepare(`DELETE FROM user_sessions WHERE sid IN (${ph})`).run(...sids);
    db.prepare(`DELETE FROM sessions WHERE sid IN (${ph})`).run(...sids);
  }
}

// ---------------------------------------------------------------------------
// POST /api/users/signup — public, students only
// Role and status are ALWAYS set server-side. Any role/status/role_id in
// the request body is silently ignored. Every signup creates a Pending Student.
// ---------------------------------------------------------------------------
router.post('/signup', signupLimiter, (req, res) => {
  // Destructure only the fields we accept — role, role_id, status intentionally excluded.
  const { full_name, id_number, email, username, password, confirm_password } = req.body;

  // Presence check
  if (!full_name || !id_number || !email || !username || !password || !confirm_password) {
    return res.status(400).json({ error: 'All fields are required.' });
  }

  // Password match
  if (password !== confirm_password) {
    return res.status(400).json({ error: 'Passwords do not match.' });
  }

  // Password policy
  if (!PASSWORD_POLICY.test(password)) {
    return res.status(422).json({
      error: 'Password must be at least 8 characters and contain an uppercase letter, a lowercase letter, and a number.',
    });
  }

  // Username uniqueness
  if (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) {
    return res.status(409).json({ error: 'Username already taken.' });
  }

  // Email uniqueness
  if (db.prepare('SELECT id FROM users WHERE email = ?').get(email.toLowerCase())) {
    return res.status(409).json({ error: 'Email already registered.' });
  }

  // Role is always 'student' for self-signup — never from user input
  const studentRole = db.prepare("SELECT id FROM roles WHERE name = 'student'").get();
  if (!studentRole) {
    return res.status(500).json({ error: 'Server configuration error: student role not found.' });
  }

  const passwordHash = bcrypt.hashSync(password, 12);

  const result = db
    .prepare(`
      INSERT INTO users (username, email, password_hash, full_name, id_number, role_id, status, password_reset_required, requested_role)
      VALUES (?, ?, ?, ?, ?, ?, 'Pending', 0, 'student')
    `)
    .run(username, email.toLowerCase(), passwordHash, full_name, id_number, studentRole.id);

  const newUserId = result.lastInsertRowid;

  // Notify all Active sysadmin users
  try {
    createForRole('sysadmin', {
      type: 'Account Approval',
      title: 'New student account request',
      message: `New student account request from ${full_name}. Approve and link to a student record.`,
    });
  } catch (err) {
    console.error('[signup] notification error:', err.message);
  }

  try {
    auditLog({
      actorId: null,
      actorName: full_name,
      actorRole: 'student',
      actionType: 'SIGNUP',
      targetTable: 'users',
      targetId: newUserId,
      newValues: { requested_role: 'student' },
    });
  } catch (err) {
    console.error('[signup] audit log error:', err.message);
  }

  return res.status(201).json({
    message: 'Your account request has been submitted. You will be notified once an administrator approves your access.',
  });
});

// ---------------------------------------------------------------------------
// POST /api/users/admin-create — SysAdmin only
// Creates a staff account (Teacher, Guidance, School Head) directly as Active.
// A generated temporary password is returned once and must be shared securely.
// ---------------------------------------------------------------------------
router.post('/admin-create', authMiddleware, requirePermission('manage_accounts'), (req, res) => {
  const { full_name, id_number, email, username, role } = req.body;

  if (!full_name || !id_number || !email || !username || !role) {
    return res.status(400).json({ error: 'full_name, id_number, email, username, and role are required.' });
  }

  if (!ADMIN_CREATABLE_ROLES.includes(role)) {
    return res.status(400).json({
      error: 'role must be one of: teacher, guidance, schoolhead.',
    });
  }

  if (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) {
    return res.status(409).json({ error: 'Username already taken.' });
  }

  if (db.prepare('SELECT id FROM users WHERE email = ?').get(email.toLowerCase())) {
    return res.status(409).json({ error: 'Email already registered.' });
  }

  const roleRow = db.prepare('SELECT id FROM roles WHERE name = ?').get(role);
  if (!roleRow) {
    return res.status(400).json({ error: 'Role not found.' });
  }

  const tempPassword = generateTempPassword();
  const hash = bcrypt.hashSync(tempPassword, 12);
  const now  = new Date().toISOString();

  const result = db.prepare(`
    INSERT INTO users (username, email, password_hash, full_name, id_number, role_id, status, password_reset_required, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'Active', 1, ?, ?)
  `).run(username, email.toLowerCase(), hash, full_name, id_number, roleRow.id, now, now);

  const newUserId = result.lastInsertRowid;

  auditLog({
    actorId:     req.user.id,
    actorName:   req.user.full_name,
    actorRole:   req.user.role,
    actionType:  'ADMIN_CREATE_STAFF',
    targetTable: 'users',
    targetId:    newUserId,
    newValues:   { username, role, full_name, id_number },
    ipAddress:   req.ip,
  });

  return res.status(201).json({
    message: `Staff account created for ${full_name}. Share the temporary password securely — it will NOT be shown again.`,
    temp_password: tempPassword,
    user: { id: newUserId, username, role, full_name, status: 'Active' },
  });
});

// ---------------------------------------------------------------------------
// GET /api/users — SysAdmin only
// ---------------------------------------------------------------------------
router.get('/', authMiddleware, requirePermission('manage_accounts'), (req, res) => {
  const { status, role, page = 1, limit = 50 } = req.query;

  const conditions = [];
  const params = [];

  if (status) {
    conditions.push('u.status = ?');
    params.push(status);
  }
  if (role) {
    conditions.push('r.name = ?');
    params.push(role);
  }

  const where = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
  const offset = (pageNum - 1) * limitNum;

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS total FROM users u JOIN roles r ON r.id = u.role_id ${where}`)
    .get(...params);
  const total = totalRow ? totalRow.total : 0;

  const users = db
    .prepare(`
      SELECT u.id, u.username, u.email, u.full_name, u.id_number,
             r.name AS role, u.status, u.password_reset_required,
             u.requested_role, u.created_at, u.updated_at
      FROM users u
      JOIN roles r ON r.id = u.role_id
      ${where}
      ORDER BY u.created_at DESC
      LIMIT ? OFFSET ?
    `)
    .all(...params, limitNum, offset);

  return res.status(200).json({
    data: users,
    pagination: {
      total,
      page: pageNum,
      limit: limitNum,
      pages: Math.ceil(total / limitNum),
    },
  });
});

// ---------------------------------------------------------------------------
// GET /api/users/:id — SysAdmin only
// ---------------------------------------------------------------------------
router.get('/:id', authMiddleware, requirePermission('manage_accounts'), (req, res) => {
  const userId = parseInt(req.params.id, 10);

  if (!userId) {
    return res.status(400).json({ error: 'Invalid user ID.' });
  }

  const user = db
    .prepare(`
      SELECT u.id, u.username, u.email, u.full_name, u.id_number,
             r.name AS role, u.status, u.password_reset_required,
             u.requested_role, u.created_at, u.updated_at
      FROM users u
      JOIN roles r ON r.id = u.role_id
      WHERE u.id = ?
    `)
    .get(userId);

  if (!user) {
    return res.status(404).json({ error: 'User not found.' });
  }

  return res.status(200).json(user);
});

// ---------------------------------------------------------------------------
// PATCH /api/users/:id/status — SysAdmin only
// ---------------------------------------------------------------------------
router.patch('/:id/status', authMiddleware, requirePermission('manage_accounts'), (req, res) => {
  const userId = parseInt(req.params.id, 10);
  if (!userId) {
    return res.status(400).json({ error: 'Invalid user ID.' });
  }

  const { status, rejection_reason, student_record_id, role: assignedRole } = req.body;
  const allowedStatuses = ['Active', 'Rejected', 'Inactive'];
  if (!status || !allowedStatuses.includes(status)) {
    return res.status(400).json({ error: 'status must be one of: Active, Rejected, Inactive.' });
  }

  // Fetch current user with role and requested_role
  const user = db
    .prepare(`
      SELECT u.id, u.status, u.full_name, r.name AS role, u.requested_role
      FROM users u JOIN roles r ON r.id = u.role_id
      WHERE u.id = ?
    `)
    .get(userId);

  if (!user) {
    return res.status(404).json({ error: 'User not found.' });
  }

  // When approving a Pending account, the SysAdmin must supply a role.
  // Pending accounts are always students (from self-signup), so the only
  // allowed confirmed role is 'student'.
  let resolvedRole = user.role;
  let assignedRoleRow = null;
  if (status === 'Active' && user.status === 'Pending') {
    if (!assignedRole || !ALLOWED_ROLES.includes(assignedRole)) {
      return res.status(422).json({
        error: 'role is required when approving a Pending account. Must be one of: teacher, guidance, schoolhead, student.',
      });
    }
    assignedRoleRow = db.prepare('SELECT id FROM roles WHERE name = ?').get(assignedRole);
    if (!assignedRoleRow) {
      return res.status(400).json({ error: 'Role not found.' });
    }
    resolvedRole = assignedRole;
  }

  // Guard: cannot approve an account that is not Pending
  if (status === 'Active' && user.status !== 'Pending' && user.status !== 'Inactive') {
    return res.status(422).json({
      error: `Cannot approve an account with status "${user.status}". Only Pending accounts can be approved.`,
    });
  }

  // Guard: cannot reject an account that is not Pending
  if (status === 'Rejected' && user.status !== 'Pending') {
    return res.status(422).json({
      error: `Cannot reject an account with status "${user.status}". Only Pending accounts can be rejected.`,
    });
  }

  // T-18: student role approval requires a valid linked student record
  let studentRecord = null;
  if (status === 'Active' && resolvedRole === 'student') {
    if (!student_record_id) {
      return res.status(422).json({ error: 'student_record_id is required when approving a Student account.' });
    }
    studentRecord = db.prepare('SELECT id, student_number, status FROM students WHERE id = ?')
      .get(parseInt(student_record_id, 10));
    if (!studentRecord) {
      return res.status(422).json({ error: 'Student record not found.' });
    }
    if (studentRecord.status !== 'Active') {
      return res.status(422).json({ error: 'Student record must be Active.' });
    }
    // Enforce unique: one active user per student record
    const existingLink = db.prepare(
      "SELECT id FROM users WHERE student_record_id = ? AND id != ? AND status != 'Inactive'"
    ).get(studentRecord.id, userId);
    if (existingLink) {
      return res.status(422).json({ error: 'This student record is already linked to another active user account.' });
    }
  }

  const oldStatus = user.status;
  const now = new Date().toISOString();

  // Build update — include role_id change and student_record_id when applicable
  const updateParams = [status, now];
  let updateSql = 'UPDATE users SET status = ?, updated_at = ?';

  if (assignedRoleRow) {
    updateSql += ', role_id = ?';
    updateParams.push(assignedRoleRow.id);
  }

  if (status === 'Rejected' && rejection_reason) {
    updateSql += ', rejection_reason = ?';
    updateParams.push(rejection_reason);
  }

  if (status === 'Active' && studentRecord) {
    updateSql += ', student_record_id = ?';
    updateParams.push(studentRecord.id);
  }

  updateSql += ' WHERE id = ?';
  updateParams.push(userId);

  db.prepare(updateSql).run(...updateParams);

  // Per-transition side effects
  if (status === 'Active' && oldStatus === 'Pending') {
    // Approve (includes student record link when studentRecord is set)
    const roleName = {
      teacher: 'Teacher', guidance: 'Guidance',
      schoolhead: 'School Head', student: 'Student',
    }[resolvedRole] || resolvedRole;
    try {
      createNotification({
        userId,
        type: 'Account Approval',
        title: 'Account approved',
        message: `Your account has been approved with the role: ${roleName}. You can now log in.`,
      });
    } catch (err) {
      console.error('[status] notification error:', err.message);
    }
    // Audit log the role assignment — record both requested and confirmed role
    const requestedRoleForAudit = db.prepare('SELECT requested_role FROM users WHERE id = ?').get(userId);
    auditLog({
      actorId: req.user.id,
      actorName: req.user.full_name,
      actorRole: req.user.role,
      actionType: 'ROLE_ASSIGNED',
      targetTable: 'users',
      targetId: userId,
      newValues: {
        confirmed_role: resolvedRole,
        requested_role: requestedRoleForAudit ? requestedRoleForAudit.requested_role : null,
      },
      ipAddress: req.ip,
    });
    // Extra audit log entry for student record linking
    if (studentRecord) {
      auditLog({
        actorId: req.user.id,
        actorName: req.user.full_name,
        actorRole: req.user.role,
        actionType: 'STUDENT_ACCOUNT_LINKED',
        targetTable: 'users',
        targetId: userId,
        newValues: { student_record_id: studentRecord.id, student_number: studentRecord.student_number },
        ipAddress: req.ip,
      });
    }
  } else if (status === 'Rejected') {
    // Reject
    const reason = rejection_reason || '';
    const msg = 'Your account request was rejected.' + (reason ? ' Reason: ' + reason : '');
    try {
      createNotification({
        userId,
        type: 'Account Approval',
        title: 'Account rejected',
        message: msg,
      });
    } catch (err) {
      console.error('[status] notification error:', err.message);
    }
  } else if (status === 'Inactive') {
    // Deactivate — invalidate all sessions first
    invalidateUserSessions(userId);
    try {
      createNotification({
        userId,
        type: 'System Notice',
        title: 'Account deactivated',
        message: 'Your account has been deactivated.',
      });
    } catch (err) {
      console.error('[status] notification error:', err.message);
    }
  } else if (status === 'Active' && oldStatus === 'Inactive') {
    // Reactivate
    try {
      createNotification({
        userId,
        type: 'Account Approval',
        title: 'Account reactivated',
        message: 'Your account has been reactivated.',
      });
    } catch (err) {
      console.error('[status] notification error:', err.message);
    }
  }

  // Audit log
  try {
    auditLog({
      actorId: req.user.id,
      actorName: req.user.full_name,
      actorRole: req.user.role,
      actionType: 'ACCOUNT_STATUS_CHANGED',
      targetTable: 'users',
      targetId: userId,
      oldValues: { status: oldStatus },
      newValues: { status },
    });
  } catch (err) {
    console.error('[status] audit log error:', err.message);
  }

  return res.status(200).json({
    message: 'User status updated.',
    user: { id: userId, status },
  });
});

// ---------------------------------------------------------------------------
// Helpers — temp password generator
// ---------------------------------------------------------------------------
function generateTempPassword() {
  const upper   = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const lower   = 'abcdefghijklmnopqrstuvwxyz';
  const digits  = '0123456789';
  const symbols = '!@#$%^&*()-_=+';
  const all     = upper + lower + digits + symbols;
  const pick    = (chars) => chars[crypto.randomInt(chars.length)];
  let pw = pick(upper) + pick(lower) + pick(digits) + pick(symbols);
  while (pw.length < 12) pw += pick(all);
  return pw.split('').sort(() => crypto.randomInt(3) - 1).join('');
}

// ---------------------------------------------------------------------------
// POST /api/users/:id/reset-password  — SysAdmin only
// ---------------------------------------------------------------------------
router.post('/:id/reset-password', authMiddleware, requirePermission('manage_accounts'), (req, res) => {
  const userId = parseInt(req.params.id, 10);
  if (!userId) return res.status(400).json({ error: 'Invalid user ID.' });

  const user = db.prepare('SELECT id, full_name FROM users WHERE id = ?').get(userId);
  if (!user) return res.status(404).json({ error: 'User not found.' });

  const tempPassword = generateTempPassword();
  const hash = bcrypt.hashSync(tempPassword, 12);
  const now  = new Date().toISOString();

  // Update user: new hash, force reset flag, timestamp
  db.prepare(`UPDATE users SET password_hash = ?, password_reset_required = 1, updated_at = ? WHERE id = ?`)
    .run(hash, now, userId);

  // Invalidate all existing sessions for this user
  invalidateUserSessions(userId);

  // Audit log
  auditLog({
    actorId:     req.user.id,
    actorName:   req.user.full_name,
    actorRole:   req.user.role,
    actionType:  'PASSWORD_RESET',
    targetTable: 'users',
    targetId:    userId,
    ipAddress:   req.ip,
  });

  // Return the temp password exactly once — never stored in plaintext
  return res.status(200).json({
    message: `Password reset for ${user.full_name}. Share the temporary password securely.`,
    temp_password: tempPassword,
  });
});

// ---------------------------------------------------------------------------
// GET /api/users/:id/participation — SysAdmin and SchoolHead only
// ---------------------------------------------------------------------------
router.get('/:id/participation', authMiddleware, requirePermission('view_participation'), (req, res) => {
  const userId = parseInt(req.params.id, 10);
  if (!userId) return res.status(400).json({ error: 'Invalid user ID.' });

  const user = db.prepare(`
    SELECT u.id, u.username, u.full_name, r.name AS role
    FROM users u JOIN roles r ON r.id = u.role_id
    WHERE u.id = ?
  `).get(userId);
  if (!user) return res.status(404).json({ error: 'User not found.' });

  const { from, to } = req.query;

  // Build a parameterized date filter clause.
  // Returns { clause: string, params: any[] } where clause uses only ? placeholders.
  // The column name is a compile-time literal passed by the caller — never from user input.
  function dateFilter(col) {
    const parts  = [];
    const params = [];
    if (from) { parts.push(`date(${col}) >= date(?)`); params.push(from); }
    if (to)   { parts.push(`date(${col}) <= date(?)`); params.push(to); }
    return { clause: parts.length ? ' AND ' + parts.join(' AND ') : '', params };
  }

  // 1. Incidents reported by this user
  const df1 = dateFilter('created_at');
  const incidentsReported = db.prepare(`
    SELECT COUNT(*) AS n FROM incidents WHERE reporter_id = ?${df1.clause}
  `).get(userId, ...df1.params).n;

  // 2. Incident assignments to this user
  const df2 = dateFilter('assigned_at');
  const incidentsAssigned = db.prepare(`
    SELECT COUNT(*) AS n FROM incident_assignments WHERE assigned_to = ?${df2.clause}
  `).get(userId, ...df2.params).n;

  // 3. Incident activity log entries by this user
  const df3 = dateFilter('created_at');
  const incidentActivityEntries = db.prepare(`
    SELECT COUNT(*) AS n FROM incident_activity_log WHERE actor_id = ?${df3.clause}
  `).get(userId, ...df3.params).n;

  // 4. Referrals submitted by this user (referring_user)
  const df4 = dateFilter('created_at');
  const referralsSubmitted = db.prepare(`
    SELECT COUNT(*) AS n FROM referrals WHERE referring_user = ?${df4.clause}
  `).get(userId, ...df4.params).n;

  // 5. Referrals assigned to this user
  const df5 = dateFilter('created_at');
  const referralsAssigned = db.prepare(`
    SELECT COUNT(*) AS n FROM referrals WHERE assigned_to = ?${df5.clause}
  `).get(userId, ...df5.params).n;

  // 6. Referral follow-ups by this user
  const df6 = dateFilter('created_at');
  const referralFollowups = db.prepare(`
    SELECT COUNT(*) AS n FROM referral_followups WHERE actor_id = ?${df6.clause}
  `).get(userId, ...df6.params).n;

  // 7. Attendance records recorded by this user
  const df7 = dateFilter('record_date');
  const attendanceRecorded = db.prepare(`
    SELECT COUNT(*) AS n FROM attendance_records WHERE recorded_by = ?${df7.clause}
  `).get(userId, ...df7.params).n;

  auditLog({
    actorId: req.user.id, actorName: req.user.full_name, actorRole: req.user.role,
    actionType: 'VIEW_PARTICIPATION', targetTable: 'users', targetId: userId, ipAddress: req.ip,
  });

  return res.json({
    user: { id: user.id, username: user.username, full_name: user.full_name, role: user.role },
    participation: {
      incidents_reported:        incidentsReported,
      incidents_assigned:        incidentsAssigned,
      incident_activity_entries: incidentActivityEntries,
      referrals_submitted:       referralsSubmitted,
      referrals_assigned:        referralsAssigned,
      referral_followups:        referralFollowups,
      attendance_recorded:       attendanceRecorded,
    },
    filters: { from: from || null, to: to || null },
  });
});

module.exports = router;
