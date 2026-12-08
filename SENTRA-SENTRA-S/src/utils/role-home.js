'use strict';

/**
 * src/utils/role-home.js
 * Each role's dashboard page (where login sends the user, and where page
 * links such as /incidents/:id open).
 */
const ROLE_HOME = Object.freeze({
  sysadmin:   '/dashboard-admin.html',
  schoolhead: '/dashboard-schoolhead.html',
  teacher:    '/dashboard-teacher.html',
  guidance:   '/dashboard-guidance.html',
  student:    '/dashboard-student.html',
});

module.exports = { ROLE_HOME };
