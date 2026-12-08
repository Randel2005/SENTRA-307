'use strict';
/**
 * public/js/floor-board.js
 *
 * Exposes window.SentraFloorBoard.init({ rootId, role })
 *
 * Live admin incident board that:
 *  - Shows floor tabs with active incident badge counts
 *  - Renders the floor SVG inline (grayscale CSS class)
 *  - Overlays one marker per room with an active incident
 *    States: new | dispatched | in_progress | resolved (hidden by default)
 *  - Shows off-campus panel
 *  - Polls /api/incidents/live-board every 30 s (idle-exempt)
 *  - "Include history" toggle shows Resolved/Closed
 *  - "Show evacuation routes" toggle removes the grayscale class
 *  - Clicking a marker opens incident popup with actions
 *  - Respects prefers-reduced-motion for pulse animations
 */
(function (global) {

  var FLOORS = [
    { key: 'ground', label: 'Ground Floor' },
    { key: '2',      label: '2nd Floor' },
    { key: '3',      label: '3rd Floor' },
    { key: '4',      label: '4th Floor' },
    { key: '5',      label: '5th Floor' },
    { key: '6',      label: '6th Floor' },
  ];

  var STATE_META = {
    new:         { icon: 'fa-circle-exclamation', label: 'New',        cls: 'fb-state-new'        },
    dispatched:  { icon: 'fa-paper-plane',        label: 'Dispatched', cls: 'fb-state-dispatched'  },
    in_progress: { icon: 'fa-spinner',            label: 'In Progress',cls: 'fb-state-inprogress'  },
    resolved:    { icon: 'fa-circle-check',       label: 'Resolved',   cls: 'fb-state-resolved'   },
  };

  function esc(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // ── State ──────────────────────────────────────────────────────────────────
  var _root            = null;
  var _role            = 'sysadmin';
  var _boardData       = { board: {}, off_campus: [] };
  var _currentFloor    = 'ground';
  var _includeHistory  = false;
  var _evacRoutes      = false;
  var _pollTimer       = null;
  var _svgCache        = {};
  var _me              = null;

  // ── Helpers ───────────────────────────────────────────────────────────────
  function countForFloor(floorLabel) {
    var rows = (_boardData.board && _boardData.board[floorLabel]) || [];
    return rows.filter(function (r) { return r.state !== 'resolved' || _includeHistory; }).length;
  }

  function totalOffCampus() {
    return (_boardData.off_campus || []).filter(function (r) {
      return r.state !== 'resolved' || _includeHistory;
    }).length;
  }

  // ── Build shell ────────────────────────────────────────────────────────────
  function buildShell() {
    _root.innerHTML =
      '<div class="fb-wrap">' +
        '<div class="fb-toolbar">' +
          '<span class="fb-safety-notice"><i class="fas fa-triangle-exclamation"></i> This system supports school-level coordination only and does not replace calling emergency services.</span>' +
          '<label class="fb-toggle"><input type="checkbox" id="fbHistory" /><span>Include history</span></label>' +
          '<label class="fb-toggle"><input type="checkbox" id="fbEvac" /><span>Show evacuation routes</span></label>' +
          '<span class="fb-poll-status" id="fbPollStatus"></span>' +
        '</div>' +
        '<div class="fb-tabs" id="fbTabs" role="tablist"></div>' +
        '<div class="fb-body">' +
          '<div class="fb-plan-scroll">' +
            '<div class="fb-plan-container">' +
              '<div id="fbPlanInner" class="fb-plan-inner fp-grayscale"></div>' +
              '<div id="fbMarkers"  class="fb-markers-layer"></div>' +
            '</div>' +
          '</div>' +
          '<div class="fb-off-campus-panel" id="fbOffCampus"></div>' +
        '</div>' +
        '<div class="fb-popup-overlay u-hidden" id="fbPopupOverlay">' +
          '<div class="fb-popup" id="fbPopup">' +
            '<div class="fb-popup-header">' +
              '<span id="fbPopupTitle"></span>' +
              '<button class="modal-close" id="fbPopupClose" type="button"><i class="fas fa-xmark"></i></button>' +
            '</div>' +
            '<div class="fb-popup-body" id="fbPopupBody"></div>' +
          '</div>' +
        '</div>' +
      '</div>';

    // Wire toggles
    var histEl = document.getElementById('fbHistory');
    if (histEl) histEl.addEventListener('change', function () {
      _includeHistory = histEl.checked;
      renderBoard();
    });

    var evacEl = document.getElementById('fbEvac');
    if (evacEl) evacEl.addEventListener('change', function () {
      _evacRoutes = evacEl.checked;
      var planInner = document.getElementById('fbPlanInner');
      if (planInner) planInner.classList.toggle('fp-grayscale', !_evacRoutes);
    });

    // Close popup
    var closeBtn = document.getElementById('fbPopupClose');
    if (closeBtn) closeBtn.addEventListener('click', closePopup);
    var overlay = document.getElementById('fbPopupOverlay');
    if (overlay) overlay.addEventListener('click', function (e) {
      if (e.target === overlay) closePopup();
    });
  }

  // ── Render tabs ────────────────────────────────────────────────────────────
  function renderTabs() {
    var tabsEl = document.getElementById('fbTabs');
    if (!tabsEl) return;
    tabsEl.innerHTML = FLOORS.map(function (f) {
      var count = countForFloor(f.label);
      var active = f.key === _currentFloor;
      return '<button role="tab" class="fp-tab' + (active ? ' fp-tab-active' : '') +
        '" data-floor="' + f.key + '" aria-selected="' + active + '">' +
        esc(f.label) +
        (count > 0 ? ' <span class="fb-floor-badge">' + count + '</span>' : '') +
        '</button>';
    }).join('') +
    '<button role="tab" class="fp-tab fp-tab-offcampus" data-floor="offcampus">' +
      'Off-campus' +
      (totalOffCampus() > 0 ? ' <span class="fb-floor-badge">' + totalOffCampus() + '</span>' : '') +
    '</button>';

    tabsEl.querySelectorAll('.fp-tab').forEach(function (btn) {
      btn.addEventListener('click', function () { switchFloor(btn.dataset.floor); });
    });
  }

  // ── Load + render SVG ─────────────────────────────────────────────────────
  async function loadSvg(floor) {
    if (_svgCache[floor]) return _svgCache[floor];
    try {
      var r = await api.get('/api/floorplans/' + floor);
      var d = await r.json();
      if (r.ok) { _svgCache[floor] = d.svg; return d.svg; }
    } catch (_) {}
    return '<p class="fp-error">Could not load floor plan.</p>';
  }

  // ── Render markers ────────────────────────────────────────────────────────
  function renderMarkers(floorLabel) {
    var markersEl = document.getElementById('fbMarkers');
    if (!markersEl) return;

    var rows = (_boardData.board && _boardData.board[floorLabel]) || [];
    var visible = rows.filter(function (r) { return r.state !== 'resolved' || _includeHistory; });

    // Group by room_label — take highest-priority state per room
    var STATE_PRIORITY = { new: 0, dispatched: 1, in_progress: 2, resolved: 3 };
    var byRoom = {};
    visible.forEach(function (r) {
      var key = r.room_label || r.location_text || 'unknown';
      if (!byRoom[key] || STATE_PRIORITY[r.state] < STATE_PRIORITY[byRoom[key].state]) {
        byRoom[key] = r;
      }
    });

    // Build markers — position from room element bbox if available, else skip
    var planSvg = document.querySelector('#fbPlanInner svg');
    var html = '';

    Object.values(byRoom).forEach(function (inc) {
      var meta = STATE_META[inc.state] || STATE_META.in_progress;

      // Find room element to get position (data-room = campus location name)
      var left = '50%', top = '50%';
      if (planSvg && inc.room_label) {
        var el = planSvg.querySelector('[data-room="' + CSS.escape(inc.room_label) + '"]');
        if (!el) {
          // Fallback: case-insensitive match
          planSvg.querySelectorAll('[data-room]').forEach(function (candidate) {
            var label = candidate.getAttribute('data-room') || '';
            if (!el && label && label.toLowerCase() === inc.room_label.toLowerCase()) {
              el = candidate;
            }
          });
        }
        if (el) {
          try {
            var bbox = el.getBoundingClientRect();
            var svgRect = planSvg.getBoundingClientRect();
            left = ((bbox.left + bbox.width / 2 - svgRect.left) / svgRect.width * 100).toFixed(1) + '%';
            top  = ((bbox.top  + bbox.height/ 2 - svgRect.top)  / svgRect.height* 100).toFixed(1) + '%';
          } catch (_) {}
        }
      }

      html += '<button type="button" class="fb-marker ' + meta.cls + '"' +
        ' data-incident-id="' + inc.id + '"' +
        ' style="left:' + left + ';top:' + top + '"' +
        ' title="' + esc(inc.reference_number) + ' — ' + esc(meta.label) + '"' +
        ' aria-label="' + esc(inc.reference_number) + ' ' + esc(meta.label) + '">' +
        '<i class="fas ' + meta.icon + '" aria-hidden="true"></i>' +
        '<span class="fb-marker-label">' + esc(meta.label) + '</span>' +
        '</button>';
    });

    markersEl.innerHTML = html;

    // Wire marker clicks
    markersEl.querySelectorAll('[data-incident-id]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        openPopup(parseInt(btn.dataset.incidentId, 10));
      });
    });
  }

  // ── Render off-campus panel ───────────────────────────────────────────────
  function renderOffCampus() {
    var el = document.getElementById('fbOffCampus');
    if (!el) return;
    var rows = (_boardData.off_campus || []).filter(function (r) {
      return r.state !== 'resolved' || _includeHistory;
    });
    if (!rows.length) { el.innerHTML = ''; return; }
    el.innerHTML =
      '<div class="fb-offcampus-header">Off-campus incidents (' + rows.length + ')</div>' +
      rows.map(function (r) {
        var meta = STATE_META[r.state] || STATE_META.in_progress;
        return '<div class="fb-offcampus-row ' + meta.cls + '">' +
          '<i class="fas ' + meta.icon + '" aria-hidden="true"></i>' +
          '<div class="fb-offcampus-info">' +
            '<strong>' + esc(r.reference_number) + '</strong>' +
            ' <span class="status-pill ' + (r.state === 'new' ? 'status-onleave' : 'status-enrolled') + '">' + esc(meta.label) + '</span>' +
            '<br><small>' + esc(r.address) + '</small>' +
          '</div>' +
          '<button class="btn-soft btn-sm" data-incident-id="' + r.id + '">View</button>' +
        '</div>';
      }).join('');

    el.querySelectorAll('[data-incident-id]').forEach(function (btn) {
      btn.addEventListener('click', function () { openPopup(parseInt(btn.dataset.incidentId, 10)); });
    });
  }

  // ── Switch floor ──────────────────────────────────────────────────────────
  async function switchFloor(floor) {
    _currentFloor = floor;
    renderTabs();

    var planInner = document.getElementById('fbPlanInner');
    var markersEl = document.getElementById('fbMarkers');
    var offCampus = document.getElementById('fbOffCampus');

    if (floor === 'offcampus') {
      if (planInner) planInner.innerHTML = '';
      if (markersEl) markersEl.innerHTML = '';
      renderOffCampus();
      return;
    }

    if (offCampus) offCampus.innerHTML = '';

    if (planInner) {
      var svg = await loadSvg(floor);
      planInner.innerHTML = svg;
      planInner.classList.toggle('fp-grayscale', !_evacRoutes);
    }

    var floorLabel = FLOORS.find(function (f) { return f.key === floor; });
    floorLabel = floorLabel ? floorLabel.label : floor;
    renderMarkers(floorLabel);
  }

  // ── Render entire board ───────────────────────────────────────────────────
  function renderBoard() {
    renderTabs();
    if (_currentFloor === 'offcampus') {
      renderOffCampus();
    } else {
      var floorLabel = FLOORS.find(function (f) { return f.key === _currentFloor; });
      floorLabel = floorLabel ? floorLabel.label : _currentFloor;
      renderMarkers(floorLabel);
    }
  }

  // ── Popup ─────────────────────────────────────────────────────────────────
  var ADMIN_ROLES = ['sysadmin', 'schoolhead'];

  async function openPopup(incidentId) {
    var overlay = document.getElementById('fbPopupOverlay');
    var body    = document.getElementById('fbPopupBody');
    var title   = document.getElementById('fbPopupTitle');
    if (!overlay || !body) return;
    if (title) title.textContent = 'Loading…';
    if (body)  body.innerHTML = '<p class="dash-muted-intro">Loading…</p>';
    overlay.classList.remove('u-hidden');

    try {
      var r   = await api.get('/api/incidents/' + incidentId);
      var inc = await r.json();
      if (!r.ok) { body.innerHTML = '<p class="error-msg">' + esc(inc.error || 'Error.') + '</p>'; return; }

      if (title) title.textContent = inc.reference_number || 'Incident';

      var isAdmin = ADMIN_ROLES.indexOf(_role) !== -1;
      var location = inc.floor_label
        ? (inc.floor_label + (inc.room_label ? ' — ' + inc.room_label : ''))
        : (inc.location_text || '—');

      body.innerHTML =
        '<div class="fb-popup-detail">' +
          '<dl class="fb-dl">' +
            '<dt>Reference</dt><dd>' + esc(inc.reference_number) + '</dd>' +
            '<dt>Category</dt><dd>' + esc(inc.category_name)    + '</dd>' +
            '<dt>Severity</dt><dd>' + (inc.severity ? esc(inc.severity) : '—') + '</dd>' +
            '<dt>Status</dt><dd><span class="status-pill">' + esc(inc.status) + '</span></dd>' +
            '<dt>Location</dt><dd>' + esc(location) + '</dd>' +
            '<dt>Date / Time</dt><dd>' + esc(inc.incident_date) + ' ' + esc(inc.incident_time || '') + '</dd>' +
            '<dt>Reported</dt><dd>' + esc(inc.created_at ? inc.created_at.slice(0,16).replace('T',' ') : '—') + '</dd>' +
            (isAdmin && inc.verification ? '<dt>Verification</dt><dd>' + esc(inc.verification) + '</dd>' : '') +
          '</dl>' +
          (isAdmin ? '<div id="fbPopupActions" class="fb-popup-actions"></div>' : '') +
        '</div>';

      // Render incident actions (verify/dispatch) for admin roles
      if (isAdmin && global.SentraIncidentActions) {
        var actionsEl = document.getElementById('fbPopupActions');
        if (actionsEl) {
          if (!_me) {
            var meR = await api.get('/api/auth/me');
            _me = meR.ok ? await meR.json() : null;
          }
          global.SentraIncidentActions.render(actionsEl, inc, {
            me: _me || { id: null, role: _role, permissions: [] },
            onChange: function () { poll(); closePopup(); },
          });
        }
      }
    } catch (_) {
      body.innerHTML = '<p class="error-msg">Could not load incident.</p>';
    }
  }

  function closePopup() {
    var overlay = document.getElementById('fbPopupOverlay');
    if (overlay) overlay.classList.add('u-hidden');
  }

  // ── Polling ───────────────────────────────────────────────────────────────
  async function poll() {
    var statusEl = document.getElementById('fbPollStatus');
    var params = _includeHistory ? '?include_history=true' : '';
    if (_currentFloor && _currentFloor !== 'offcampus') params += (params ? '&' : '?') + 'floor=' + _currentFloor;

    try {
      var r = await api.get('/api/incidents/live-board' + params);
      var d = await r.json();
      if (r.ok) {
        _boardData = d;
        renderBoard();
        if (statusEl) statusEl.textContent = 'Updated ' + new Date().toLocaleTimeString();
      }
    } catch (_) {
      if (statusEl) statusEl.textContent = 'Poll failed';
    }
  }

  function startPolling() {
    poll();
    _pollTimer = setInterval(poll, 30000);
  }

  // ── Jump to floor + highlight room (for notification click) ───────────────
  function jumpTo(floorKey, roomLabel) {
    if (!floorKey) return;
    _currentFloor = floorKey;
    switchFloor(floorKey).then(function () {
      if (!roomLabel) return;
      var planInner = document.getElementById('fbPlanInner');
      if (!planInner) return;
      var els = planInner.querySelectorAll('[data-room="' + CSS.escape(roomLabel) + '"]');
      els.forEach(function (el) { el.classList.add('fp-room-selected'); });
      if (els[0]) {
        els[0].scrollIntoView && els[0].scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  }

  // ── Public init ───────────────────────────────────────────────────────────
  function init(cfg) {
    cfg = cfg || {};
    _root = document.getElementById(cfg.rootId || 'floorBoardRoot');
    if (!_root) return;
    _role = cfg.role || 'sysadmin';

    buildShell();
    startPolling();
  }

  global.SentraFloorBoard = { init: init, jumpTo: jumpTo, poll: poll };

})(window);
