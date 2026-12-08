'use strict';
/**
 * public/js/public-report.js
 * "Submit Incident Report" on the landing page (index.html), for people
 * without an account. The same form as the dashboards' (incidents.js):
 *   On Campus  — Location Description, Pick on Floor Plan, Campus Location
 *   Off Campus — satellite map with the response area, a pin that fills in
 *                the address, Connection to School
 * plus free-text Involved Parties. No attachments or student record lookups
 * without an account.
 *
 * Everything loads from /api/public/... (no login needed) and the report goes
 * to POST /api/public/report. Needs api.js, campus-locations.js,
 * floor-plan-picker.js, Leaflet and off-campus-map.js.
 */
(function (global) {

  var PUBLIC = '/api/public';
  var MAX_PARTIES = 20;

  function esc(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function todayISO() {
    var d = new Date();
    return d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }

  function $(id) { return document.getElementById(id); }

  var _picked = null;    // { floorLabel, roomLabel } from the floor plan
  var _floorPicker = null;
  var _parties = [];     // [{ party_text }]
  var _files   = [];     // File objects selected for upload

  // ── Categories ────────────────────────────────────────────────────────────
  async function loadCategories() {
    var sel = $('prCategory');
    if (!sel) return;
    try {
      var r = await api.get(PUBLIC + '/categories');
      var d = await r.json();
      if (!r.ok) throw new Error('categories');
      sel.innerHTML = '<option value="">— Select category —</option>' +
        (d.data || []).map(function (c) {
          return '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>';
        }).join('');
    } catch (_) {
      sel.innerHTML = '<option value="">Could not load categories</option>';
    }
  }

  // ── Location type: On Campus / Off Campus ─────────────────────────────────
  function wireLocationType() {
    var sel = $('prLocType');
    if (!sel) return;
    sel.addEventListener('change', function () {
      var isOff = sel.value === 'Off Campus';
      // On Campus only: Location Description, floor plan and campus location.
      ['prLocationField', 'prFloorPickField', 'prCampusLocField'].forEach(function (id) {
        var el = $(id);
        if (el) el.classList.toggle('u-hidden', isOff);
      });
      var offWrap = $('prOffCampusWrap');
      if (offWrap) offWrap.classList.toggle('u-hidden', !isOff);
      // A hidden required field would block the form from submitting
      var locIn = $('prLocation');
      if (locIn) locIn.required = !isOff;

      if (isOff && global.SentraOffCampusMap) {
        if (offWrap) offWrap.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        global.SentraOffCampusMap.show({
          containerId: 'prOffCampusMap',
          statusId:    'prPinStatus',
          clearBtnId:  'prPinClear',
          apiBase:     PUBLIC + '/response-area',
          onChange:    onPinChange,
          onAddress:   onPinAddress,
        });
        // Back to Off Campus with a pin already set: fill in its address again
        var kept = global.SentraOffCampusMap.getPin();
        if (kept && kept.address) applyPinAddress(kept.address, false);
      }
    });
  }

  // ── Floor plan picker and campus location ─────────────────────────────────
  function wireFloorPicker() {
    var locSel = $('prCampusLoc');
    if (locSel && typeof global.populateCampusLocationDropdown === 'function') {
      global.populateCampusLocationDropdown(locSel, $('prCampusLocField'), PUBLIC + '/campus-locations');
    }
    if (!$('prFloorPicker') || !global.SentraFloorPicker) return;
    _floorPicker = global.SentraFloorPicker.init({
      containerId:  'prFloorPicker',
      reporterOnly: true,
      planUrl:      PUBLIC + '/floorplans/',
      onPick: function (data) {
        _picked = { floorLabel: data.floorLabel, roomLabel: data.roomLabel };
        var locIn = $('prLocation');
        if (locIn) locIn.value = data.locationText;
        // Select the matching Campus Location (same name and floor)
        if (locSel && typeof global.selectCampusLocationByRoom === 'function') {
          global.selectCampusLocationByRoom(locSel, data.floorLabel, data.roomLabel);
        }
      },
    });
  }

  // ── Off Campus address from the pin ───────────────────────────────────────
  // Only text the form put there itself is replaced: if the reporter typed
  // their own, the pin's address is offered with a "Use this" button instead.
  var _autoPlace = '';
  var _placeHintDefault = '';
  var SCC_QUERY  = "St. Cecilia's College Cebu";
  var GMAPS_BASE = 'https://www.google.com/maps/search/?api=1&query=';

  function placeValue() { var el = $('prPlaceText'); return el ? el.value.trim() : ''; }
  function placeIsAuto() { var cur = placeValue(); return !cur || cur === _autoPlace; }

  function updateGmapsLink() {
    var link = $('prGmapsLink');
    if (!link) return;
    var pin = global.SentraOffCampusMap ? global.SentraOffCampusMap.getPin() : null;
    var addr = placeValue();
    var query = pin ? pin.lat + ',' + pin.lng : (addr ? addr + ' near ' + SCC_QUERY : SCC_QUERY);
    link.href = GMAPS_BASE + encodeURIComponent(query);
  }

  function setPlaceHint(mode, address) {
    var hint = $('prPlaceHint');
    if (!hint) return;
    hint.textContent = '';
    hint.classList.toggle('oc-place-hint-filled', mode === 'filled');
    if (mode === 'looking') {
      hint.textContent = 'Finding the address of the pin…';
    } else if (mode === 'filled') {
      var icon = document.createElement('i');
      icon.className = 'fas fa-location-dot';
      icon.setAttribute('aria-hidden', 'true');
      hint.appendChild(icon);
      hint.appendChild(document.createTextNode(' Filled in from the pin. You can edit it.'));
    } else if (mode === 'suggest') {
      hint.appendChild(document.createTextNode('From the pin: '));
      var strong = document.createElement('strong');
      strong.textContent = address;
      hint.appendChild(strong);
      hint.appendChild(document.createTextNode(' '));
      var useBtn = document.createElement('button');
      useBtn.type = 'button';
      useBtn.className = 'oc-use-address';
      useBtn.textContent = 'Use this';
      useBtn.addEventListener('click', function () { applyPinAddress(address, true); });
      hint.appendChild(useBtn);
    } else if (mode === 'failed') {
      hint.textContent = 'The address of the pin could not be found. Type the address or landmark here.';
    } else {
      hint.textContent = _placeHintDefault;
    }
  }

  function applyPinAddress(address, force) {
    var input = $('prPlaceText');
    if (!input || !address) return;
    if (force || placeIsAuto()) {
      input.value = address;
      _autoPlace = address;
      setPlaceHint('filled');
    } else {
      setPlaceHint('suggest', address);
    }
    updateGmapsLink();
  }

  function onPinChange(pin) {
    if (pin) {
      if (placeIsAuto()) setPlaceHint('looking');
    } else {
      // Pin removed: take back only what the form filled in itself
      var input = $('prPlaceText');
      if (input && _autoPlace && input.value.trim() === _autoPlace) input.value = '';
      _autoPlace = '';
      setPlaceHint('default');
    }
    updateGmapsLink();
  }

  function onPinAddress(address) {
    if (address) applyPinAddress(address, false);
    else setPlaceHint(placeIsAuto() ? 'failed' : 'default');
  }

  function wirePlaceInput() {
    var input = $('prPlaceText');
    var hint = $('prPlaceHint');
    _placeHintDefault = hint ? hint.textContent : '';
    if (!input) return;
    input.addEventListener('input', function () {
      if (hint && hint.classList.contains('oc-place-hint-filled') && input.value.trim() !== _autoPlace) {
        setPlaceHint('default');
      }
      updateGmapsLink();
    });
    updateGmapsLink();
  }

  // ── File attachments ──────────────────────────────────────────────────────
  var MAX_FILES     = 3;
  var MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB
  var ALLOWED_TYPES = ['image/jpeg', 'image/png', 'application/pdf'];
  var ALLOWED_EXT   = /\.(jpg|jpeg|png|pdf)$/i;

  function renderFilePreview() {
    var preview  = $('prFilePreview');
    var subtext  = $('prFileSubtext');
    var errEl    = $('prFileError');
    if (errEl) errEl.textContent = '';
    var remaining = MAX_FILES - _files.length;
    if (subtext) {
      subtext.textContent = _files.length === 0
        ? 'JPG, PNG, PDF \u2014 max\u00a05\u00a0MB each. 3 files allowed.'
        : 'JPG, PNG, PDF \u2014 max\u00a05\u00a0MB each. ' + remaining + ' more allowed.';
    }
    if (!preview) return;
    if (!_files.length) {
      preview.innerHTML = '<p class="file-preview-empty">No attachments yet.</p>';
      return;
    }
    preview.innerHTML = _files.map(function (f, i) {
      var size = f.size < 1024
        ? f.size + '\u00a0B'
        : f.size < 1024 * 1024
          ? (f.size / 1024).toFixed(1) + '\u00a0KB'
          : (f.size / (1024 * 1024)).toFixed(1) + '\u00a0MB';
      var iconClass = f.type === 'application/pdf' ? 'fa-file-pdf' : 'fa-image';
      return '<div class="file-preview-item">' +
        '<div class="file-preview-icon"><i class="fas ' + iconClass + '" aria-hidden="true"></i></div>' +
        '<div class="file-preview-info">' +
          '<div class="file-preview-name">' + esc(f.name) + '</div>' +
          '<div class="file-preview-size">' + size + '</div>' +
        '</div>' +
        '<button type="button" class="btn-icon btn-danger" data-fidx="' + i + '" title="Remove" aria-label="Remove ' + esc(f.name) + '">' +
          '<i class="fas fa-xmark"></i>' +
        '</button>' +
      '</div>';
    }).join('');
    preview.querySelectorAll('[data-fidx]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        _files.splice(parseInt(btn.dataset.fidx, 10), 1);
        renderFilePreview();
      });
    });
  }

  function addFiles(fileList) {
    var errEl = $('prFileError');
    if (errEl) errEl.textContent = '';
    var added = 0;
    for (var i = 0; i < fileList.length; i++) {
      var f = fileList[i];
      if (_files.length >= MAX_FILES) {
        if (errEl) errEl.textContent = 'Maximum ' + MAX_FILES + ' files allowed.';
        break;
      }
      if (!ALLOWED_TYPES.includes(f.type) && !ALLOWED_EXT.test(f.name)) {
        if (errEl) errEl.textContent = 'Only JPG, PNG, and PDF files are allowed.';
        continue;
      }
      if (f.size > MAX_FILE_SIZE) {
        if (errEl) errEl.textContent = esc(f.name) + ' exceeds the 5\u00a0MB limit.';
        continue;
      }
      // Prevent duplicates by name + size
      var dup = _files.some(function (x) { return x.name === f.name && x.size === f.size; });
      if (!dup) { _files.push(f); added++; }
    }
    renderFilePreview();
  }

  function wireFileUpload() {
    var dropzone = $('prFileDropzone');
    var input    = $('prFileInput');
    if (!dropzone || !input) return;

    // Click zone → open file browser
    dropzone.addEventListener('click', function () { input.click(); });
    dropzone.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); }
    });

    // File picker change
    input.addEventListener('change', function () {
      if (input.files && input.files.length) {
        addFiles(input.files);
        input.value = ''; // reset so same file can be re-added after removal
      }
    });

    // Drag & drop
    dropzone.addEventListener('dragover', function (e) {
      e.preventDefault();
      dropzone.classList.add('dropzone-drag');
    });
    dropzone.addEventListener('dragleave', function () {
      dropzone.classList.remove('dropzone-drag');
    });
    dropzone.addEventListener('drop', function (e) {
      e.preventDefault();
      dropzone.classList.remove('dropzone-drag');
      if (e.dataTransfer && e.dataTransfer.files.length) {
        addFiles(e.dataTransfer.files);
      }
    });

    renderFilePreview();
  }

  // ── Involved parties (free text) ──────────────────────────────────────────
  function renderParties() {
    var list = $('prPartyList');
    if (!list) return;
    if (!_parties.length) {
      list.innerHTML = '<p class="party-empty">No parties added yet.</p>';
      return;
    }
    list.innerHTML = _parties.map(function (p, i) {
      return '<div class="party-row">' +
          '<span class="party-name">' + esc(p.party_text) + '</span>' +
          '<button type="button" class="btn-icon btn-danger" data-idx="' + i + '" title="Remove" aria-label="Remove ' + esc(p.party_text) + '">' +
            '<i class="fas fa-xmark"></i>' +
          '</button>' +
        '</div>';
    }).join('');
  }

  function wireParties() {
    var input = $('prPartyText');
    var addBtn = $('prPartyAddBtn');
    var errEl = $('prPartyError');
    var list = $('prPartyList');
    function add() {
      var text = input ? input.value.trim() : '';
      if (errEl) errEl.textContent = '';
      if (!text) return;
      if (_parties.length >= MAX_PARTIES) {
        if (errEl) errEl.textContent = 'At most ' + MAX_PARTIES + ' involved parties can be listed.';
        return;
      }
      _parties.push({ party_text: text });
      input.value = '';
      renderParties();
    }
    if (addBtn) addBtn.addEventListener('click', add);
    if (input) {
      // Enter adds the party instead of submitting the whole form
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); add(); }
      });
    }
    if (list) {
      list.addEventListener('click', function (e) {
        var btn = e.target.closest('button[data-idx]');
        if (!btn) return;
        _parties.splice(parseInt(btn.dataset.idx, 10), 1);
        renderParties();
      });
    }
    renderParties();
  }

  // ── Submit ────────────────────────────────────────────────────────────────
  async function handleSubmit(e) {
    e.preventDefault();
    var errEl = $('prError');
    var okEl  = $('prSuccess');
    var btn   = $('prSubmitBtn');
    if (errEl) errEl.textContent = '';
    if (okEl)  okEl.classList.add('u-hidden');

    var location_type = ($('prLocType') || {}).value === 'Off Campus' ? 'Off Campus' : 'On Campus';
    var offCampus = location_type === 'Off Campus';
    var body = {
      reporter_name:     (($('prName') || {}).value || '').trim() || null,
      category_id:       ($('prCategory') || {}).value || '',
      incident_date:     ($('prDate') || {}).value || '',
      incident_time:     ($('prTime') || {}).value || '',
      location_type:     location_type,
      location_text:     (($('prLocation') || {}).value || '').trim(),
      description:       (($('prDescription') || {}).value || '').trim(),
      campus_location_id: null,
      floor_label:       null,
      room_label:        null,
      place_text:        null,
      school_connection: null,
      parties:           _parties.map(function (p) { return { party_text: p.party_text }; }),
    };

    var pin = null;
    if (offCampus) {
      // Off Campus has no Location Description: the address is the location.
      // With a pin, a blank address is filled in from it.
      pin = global.SentraOffCampusMap ? global.SentraOffCampusMap.getPin() : null;
      var place = placeValue();
      if (!place && pin && pin.address) place = pin.address;
      body.place_text = place || null;
      body.location_text = place;
      body.school_connection = (($('prSchoolConn') || {}).value || '').trim() || null;
      if (pin) { body.off_campus_lat = pin.lat; body.off_campus_lng = pin.lng; }
    } else {
      var locSel = $('prCampusLoc');
      body.campus_location_id = locSel && locSel.value ? parseInt(locSel.value, 10) : null;
      body.floor_label = _picked ? _picked.floorLabel : null;
      body.room_label  = _picked ? _picked.roomLabel : null;
    }

    var missing = [];
    if (!body.category_id)   missing.push('category');
    if (!body.incident_date) missing.push('date');
    if (!body.incident_time) missing.push('time');
    if (!offCampus && !body.location_text) missing.push('location description');
    if (offCampus && !body.place_text && !pin) missing.push('the address or a pin on the map');
    if (!body.description)   missing.push('description');
    if (missing.length) {
      if (errEl) errEl.textContent = 'Please fill in: ' + missing.join(', ') + '.';
      return;
    }
    if (body.incident_date > todayISO()) {
      if (errEl) errEl.textContent = 'Incident date cannot be in the future.';
      return;
    }
    body.category_id = parseInt(body.category_id, 10);

    if (btn) btn.disabled = true;
    var r, d;
    try {
      // /api/public/report needs no session or CSRF token.
      // If files are attached, use multipart/form-data; else use JSON.
      if (_files.length > 0) {
        var fd = new FormData();
        fd.append('data', JSON.stringify(body));
        _files.forEach(function (f) { fd.append('files', f, f.name); });
        r = await fetch(PUBLIC + '/report', {
          method: 'POST',
          credentials: 'same-origin',
          body: fd,
        });
      } else {
        r = await fetch(PUBLIC + '/report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify(body),
        });
      }
      d = await r.json().catch(function () { return {}; });
    } catch (_) {
      if (errEl) errEl.textContent = 'Network error. Please try again.';
      if (btn) btn.disabled = false;
      return;
    }
    if (btn) btn.disabled = false;

    if (!r.ok) {
      if (errEl) errEl.textContent = (d && d.error) || 'Submission failed. Please try again.';
      return;
    }

    resetForm();
    if (okEl) {
      okEl.innerHTML =
        '<i class="fas fa-circle-check"></i> <span>Report submitted. ' +
        'Your reference number is <strong>' + esc(d.reference_number) + '</strong>. ' +
        'Keep it for follow-up.</span>';
      okEl.classList.remove('u-hidden');
      okEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  function resetForm() {
    var form = $('publicReportForm');
    if (form) form.reset();
    _picked = null;
    if (_floorPicker) _floorPicker.setFloor('ground');
    _parties = [];
    _files   = [];
    _autoPlace = '';
    renderParties();
    renderFilePreview();
    setPlaceHint('default');
    if (global.SentraOffCampusMap) global.SentraOffCampusMap.clearPin();
    // reset() puts Location Type back to On Campus; show the On Campus fields again
    var locType = $('prLocType');
    if (locType) locType.dispatchEvent(new Event('change'));
    var dateIn = $('prDate');
    if (dateIn) dateIn.max = todayISO();
    updateGmapsLink();
  }

  document.addEventListener('DOMContentLoaded', function () {
    var form = $('publicReportForm');
    if (!form) return;
    var dateIn = $('prDate');
    if (dateIn) dateIn.max = todayISO();

    loadCategories();
    wireLocationType();
    wireFloorPicker();
    wirePlaceInput();
    wireParties();
    wireFileUpload();
    form.addEventListener('submit', handleSubmit);
  });

})(window);
