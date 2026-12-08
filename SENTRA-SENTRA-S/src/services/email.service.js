'use strict';

/**
 * src/services/email.service.js
 *
 * Sends incident dispatch emails to external safety responders via Gmail SMTP.
 * Credentials are read from environment variables — never hard-coded.
 *
 * EMAIL_USER         — Gmail address
 * EMAIL_APP_PASSWORD — Gmail App Password (not the account password)
 * EMAIL_FROM         — Sender display name + address (optional; defaults to EMAIL_USER)
 *
 * When SMTP is not configured:
 *   isConfigured() returns false.
 *   sendDispatch() resolves with { ok: false, skipped: true, error: 'SMTP not configured.' }.
 *
 * Tests override this module via process.env.EMAIL_MOCK = '1'
 *   sendDispatch() resolves with { ok: true, mocked: true }.
 */

const nodemailer = require('nodemailer');

function isConfigured() {
  return !!(process.env.EMAIL_USER && process.env.EMAIL_APP_PASSWORD);
}

function isMocked() {
  return process.env.EMAIL_MOCK === '1';
}

function createTransport() {
  return nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_APP_PASSWORD,
    },
  });
}

/**
 * Sends a dispatch email to a single responder.
 *
 * @param {object} opts
 * @param {string} opts.to              Responder email address
 * @param {string} opts.responderName   Responder's full name (for greeting)
 * @param {string} opts.referenceNumber e.g. INC-2026-0001
 * @param {string} opts.category        Category name
 * @param {string} opts.severity        Low / Moderate / High / Critical
 * @param {string} opts.incidentDate    YYYY-MM-DD
 * @param {string} opts.incidentTime    HH:MM
 * @param {string} opts.locationText    Free-text location
 * @param {string} opts.description     Incident description (truncated to 500 chars)
 *
 * @returns {Promise<{ok:boolean, messageId?:string, error?:string, skipped?:boolean, mocked?:boolean}>}
 */
async function sendDispatch(opts) {
  if (isMocked()) {
    return { ok: true, mocked: true, messageId: 'mock-' + Date.now() };
  }

  if (!isConfigured()) {
    return { ok: false, skipped: true, error: 'SMTP not configured. Set EMAIL_USER and EMAIL_APP_PASSWORD in .env.' };
  }

  const from = process.env.EMAIL_FROM || process.env.EMAIL_USER;
  const subject = `[SENTRA] Safety Incident Dispatch — ${opts.referenceNumber}`;

  const shortDesc = String(opts.description || '').trim().slice(0, 500);
  const ellipsis = opts.description && opts.description.trim().length > 500 ? '…' : '';

  const text = [
    `Dear ${opts.responderName},`,
    '',
    'You have been dispatched to respond to a school safety incident.',
    '',
    '────────────────────────────────────────',
    `Reference:   ${opts.referenceNumber}`,
    `Category:    ${opts.category}`,
    `Severity:    ${opts.severity}`,
    `Date / Time: ${opts.incidentDate}  ${opts.incidentTime || ''}`,
    `Location:    ${opts.locationText}`,
    '',
    'Summary:',
    shortDesc + ellipsis,
    '────────────────────────────────────────',
    '',
    'Please coordinate with the school administrator for further details.',
    '',
    'This message does not replace calling emergency services.',
    'If there is immediate danger to life, call 911 (or your local emergency number) first.',
    '',
    '— SENTRA School Safety System',
    '   This is an automated message. Do not reply to this email.',
  ].join('\n');

  const html = `
<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"/></head>
<body style="font-family:Arial,sans-serif;color:#1a1a1a;max-width:600px;margin:auto;padding:24px;">
  <div style="background:#800000;color:#fff;padding:16px 24px;border-radius:6px 6px 0 0;">
    <strong style="font-size:16px;">SENTRA — Safety Incident Dispatch</strong>
  </div>
  <div style="border:1px solid #e0d0d0;border-top:none;padding:24px;border-radius:0 0 6px 6px;">
    <p>Dear <strong>${esc(opts.responderName)}</strong>,</p>
    <p>You have been dispatched to respond to a school safety incident.</p>
    <table style="width:100%;border-collapse:collapse;margin:16px 0;">
      <tr><td style="padding:6px 12px 6px 0;font-weight:600;white-space:nowrap;width:120px;">Reference</td><td style="padding:6px 0;">${esc(opts.referenceNumber)}</td></tr>
      <tr style="background:#fdf2f2;"><td style="padding:6px 12px 6px 0;font-weight:600;">Category</td><td style="padding:6px 0;">${esc(opts.category)}</td></tr>
      <tr><td style="padding:6px 12px 6px 0;font-weight:600;">Severity</td><td style="padding:6px 0;"><strong style="color:#800000;">${esc(opts.severity)}</strong></td></tr>
      <tr style="background:#fdf2f2;"><td style="padding:6px 12px 6px 0;font-weight:600;">Date / Time</td><td style="padding:6px 0;">${esc(opts.incidentDate)} ${esc(opts.incidentTime || '')}</td></tr>
      <tr><td style="padding:6px 12px 6px 0;font-weight:600;">Location</td><td style="padding:6px 0;">${esc(opts.locationText)}</td></tr>
    </table>
    <p><strong>Summary:</strong></p>
    <p style="background:#fdf2f2;padding:12px;border-left:3px solid #800000;white-space:pre-wrap;">${esc(shortDesc)}${ellipsis ? '…' : ''}</p>
    <p>Please coordinate with the school administrator for further details.</p>
    <hr style="border:none;border-top:1px solid #e0d0d0;margin:20px 0;"/>
    <p style="background:#fff3cd;padding:10px 14px;border-left:4px solid #d9960a;border-radius:4px;">
      <strong>⚠ This message does not replace calling emergency services.</strong><br/>
      If there is immediate danger to life, call 911 (or your local emergency number) first.
    </p>
    <p style="font-size:12px;color:#888;margin-top:16px;">
      — SENTRA School Safety System. This is an automated message. Do not reply.
    </p>
  </div>
</body>
</html>`;

  try {
    const transport = createTransport();
    const info = await transport.sendMail({ from, to: opts.to, subject, text, html });
    return { ok: true, messageId: info.messageId };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

function esc(v) {
  return String(v === null || v === undefined ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

module.exports = { isConfigured, isMocked, sendDispatch };
