'use strict';
/**
 * public/js/responders.js
 * Manages the Safety Responders panel in the admin dashboard.
 * Loads, adds, and edits external responder contact records via /api/responders.
 */
(function () {

  function esc(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ── Load & render ──────────────────────────────────────────────────────────
  async function loadResponders() {
    var tbody  = document.getElementById('responderTableBody');
    var countEl = document.getElementById('responderCount');
    if (!tbody) return;
    tbody.innerHTML = '<tr><td colspan="5" class="table-empty">Loading…</td></tr>';

    var res, data;
    try {
      res  = await api.get('/api/responders');
      data = await res.json();
    } catch (_) {
      tbody.innerHTML = '<tr><td colspan="5" class="table-empty">Could not load responders.</td></tr>';
      return;
    }

    var rows = res.ok ? (data.data || []) : [];
    if (countEl) countEl.textContent = 'Showing ' + rows.length + ' responder' + (rows.length === 1 ? '' : 's') + '.';

    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="table-empty">No responders found. Add one to enable email dispatch.</td></tr>';
      return;
    }

    tbody.innerHTML = rows.map(function (r) {
      var statusPill = r.is_active
        ? '<span class="status-pill status-enrolled">Active</span>'
        : '<span class="status-pill status-inactive">Inactive</span>';
      return (
        '<tr>' +
          '<td>' + esc(r.full_name) + '</td>' +
          '<td>' + esc(r.email) + '</td>' +
          '<td>' + (r.phone ? esc(r.phone) : '<span class="muted-inline">—</span>') + '</td>' +
          '<td>' + statusPill + '</td>' +
          '<td><div class="row-actions">' +
            '<button class="btn-icon" title="Edit" data-action="edit-responder" data-id="' + r.id + '"><i class="fas fa-pen"></i></button>' +
            (r.is_active
              ? '<button class="btn-icon danger" title="Deactivate" data-action="deactivate-responder" data-id="' + r.id + '" data-name="' + esc(r.full_name) + '"><i class="fas fa-ban"></i></button>'
              : '<button class="btn-icon" title="Reactivate" data-action="reactivate-responder" data-id="' + r.id + '" data-name="' + esc(r.full_name) + '"><i class="fas fa-circle-check"></i></button>') +
          '</div></td>' +
        '</tr>'
      );
    }).join('');

    // Store rows for edit modal
    tbody._rows = rows;

    // Wire row actions
    tbody.querySelectorAll('[data-action]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var action = btn.dataset.action;
        var id = parseInt(btn.dataset.id, 10);
        if (action === 'edit-responder') {
          var row = rows.find(function (r) { return r.id === id; });
          if (row) openEditModal(row);
        } else if (action === 'deactivate-responder' || action === 'reactivate-responder') {
          var newActive = action === 'reactivate-responder' ? 1 : 0;
          var label = newActive ? 'Reactivate' : 'Deactivate';
          if (typeof confirmAction === 'function') {
            confirmAction(label + ' responder "' + btn.dataset.name + '"?', function () {
              patchResponder(id, { is_active: !!newActive });
            });
          } else {
            patchResponder(id, { is_active: !!newActive });
          }
        }
      });
    });
  }

  // ── Patch helper ───────────────────────────────────────────────────────────
  async function patchResponder(id, body) {
    var res = await api.patch('/api/responders/' + id, body);
    if (res.ok) loadResponders();
    else {
      var d = await res.json();
      alert(d.error || 'Failed to update responder.');
    }
  }

  // ── Add modal ──────────────────────────────────────────────────────────────
  function openAddModal() {
    openFormModal(null);
  }

  function openEditModal(row) {
    openFormModal(row);
  }

  function openFormModal(row) {
    var isEdit = !!row;
    var title  = isEdit ? 'Edit Responder' : 'Add Responder';

    document.getElementById('confirmModalTitle').innerHTML =
      '<i class="fas fa-person-running"></i> ' + title;
    document.getElementById('confirmModalMessage').textContent =
      isEdit
        ? 'Update the contact details for this safety responder.'
        : 'Add an external safety responder who will receive email dispatch notifications.';
    document.getElementById('confirmModalExtra').innerHTML = `
      <div class="input-group" style="margin-bottom:10px;">
        <label style="display:block;margin-bottom:4px;font-weight:600;">Full Name <span class="req-mark">*</span></label>
        <input id="respFormName" class="search-input" type="text" maxlength="200"
          placeholder="e.g. Officer Juan Dela Cruz" style="width:100%;"
          value="${esc(row ? row.full_name : '')}" />
      </div>
      <div class="input-group" style="margin-bottom:10px;">
        <label style="display:block;margin-bottom:4px;font-weight:600;">Email <span class="req-mark">*</span></label>
        <input id="respFormEmail" class="search-input" type="email" maxlength="254"
          placeholder="responder@organization.gov.ph" style="width:100%;"
          value="${esc(row ? row.email : '')}" />
      </div>
      <div class="input-group" style="margin-bottom:10px;">
        <label style="display:block;margin-bottom:4px;font-weight:600;">Phone <span class="field-hint">(optional)</span></label>
        <input id="respFormPhone" class="search-input" type="text" maxlength="50"
          placeholder="e.g. +63 912 345 6789" style="width:100%;"
          value="${esc(row ? (row.phone || '') : '')}" />
      </div>
      <p id="respFormError" class="error-msg"></p>`;

    document.getElementById('confirmModalOk').textContent = isEdit ? 'Save Changes' : 'Add Responder';
    document.getElementById('confirmModal').classList.add('open');

    // Replace OK button to avoid stale listeners
    var okBtn = document.getElementById('confirmModalOk');
    var newOk = okBtn.cloneNode(true);
    okBtn.parentNode.replaceChild(newOk, okBtn);

    newOk.addEventListener('click', async function () {
      var name  = document.getElementById('respFormName').value.trim();
      var email = document.getElementById('respFormEmail').value.trim();
      var phone = document.getElementById('respFormPhone').value.trim();
      var errEl = document.getElementById('respFormError');
      errEl.textContent = '';

      if (!name || !email) {
        errEl.textContent = 'Full name and email are required.';
        return;
      }

      var res, d;
      if (isEdit) {
        res = await api.patch('/api/responders/' + row.id, { full_name: name, email: email, phone: phone || null });
      } else {
        res = await api.post('/api/responders', { full_name: name, email: email, phone: phone || null });
      }
      d = await res.json();
      if (!res.ok) {
        errEl.textContent = d.error || 'Failed to save responder.';
        return;
      }

      document.getElementById('confirmModal').classList.remove('open');
      document.getElementById('confirmModalOk').textContent = 'Confirm';
      loadResponders();
    });
  }

  // ── Auto-init ──────────────────────────────────────────────────────────────
  document.addEventListener('DOMContentLoaded', function () {
    var addBtn = document.getElementById('responderAddBtn');
    if (addBtn) addBtn.addEventListener('click', openAddModal);

    // Load when section becomes active
    document.querySelectorAll('.dash-nav-item[data-section="responders"]').forEach(function (link) {
      link.addEventListener('click', loadResponders);
    });

    var section = document.getElementById('responders');
    if (section && section.classList.contains('active')) loadResponders();
  });

  // expose for onSectionChange hook in dashboard-admin.js
  window.loadResponders = loadResponders;

})();
