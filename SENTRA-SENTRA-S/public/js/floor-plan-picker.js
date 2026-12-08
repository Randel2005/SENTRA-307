'use strict';
/**
 * public/js/floor-plan-picker.js
 *
 * Exposes window.SentraFloorPicker.init(opts) → returns a picker instance.
 * Multiple independent instances can exist on the same page.
 *
 * opts:
 *   containerId   {string}   id of the wrapper <div>
 *   onPick(data)  {function} called when a room is clicked (picker mode)
 *                             data = { floor, floorLabel, roomLabel, locationText }
 *   browseOnly    {boolean}  true = show room tooltip on click, no "Selected:" text
 *                             used for the student Facility Map view
 *   planUrl       {string}   where floor plans load from (default '/api/floorplans/');
 *                             the landing page uses '/api/public/floorplans/'
 *
 * Also provides SentraFloorPicker.setFloor(floor) on the last-created instance
 * for backward-compat with floor-board.js.
 *
 * SVG convention (public/floor_*.svg): every clickable room shape is
 *   <rect class="room" data-room="<campus_locations.name>" …/>
 * so onPick's floorLabel matches campus_locations.floor_label and roomLabel
 * matches campus_locations.name. One location may span several shapes (e.g. two
 * "Restrooms (… — Male)" rects); they share the data-room value and highlight together.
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

  function esc(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  var _svgCache = {};

  // ── Build shell ───────────────────────────────────────────────────────────
  function buildShell(container, browseOnly) {
    container.innerHTML =
      '<div class="fp-wrap">' +
        '<div class="fp-tabs" id="fpTabs_' + container.id + '" role="tablist">' +
          FLOORS.map(function (f, i) {
            return '<button role="tab" class="fp-tab' + (i === 0 ? ' fp-tab-active' : '') +
              '" data-floor="' + f.key + '" aria-selected="' + (i === 0) + '">' +
              esc(f.label) + '</button>';
          }).join('') +
        '</div>' +
        '<div class="fp-plan-scroll">' +
          '<div class="fp-plan-wrap">' +
            '<div id="fpPlanInner_' + container.id + '" class="fp-plan-inner">Loading floor plan\u2026</div>' +
            '<div id="fpMarkers_' + container.id + '" class="fp-markers"></div>' +
          '</div>' +
        '</div>' +
        (browseOnly
          ? '<p class="fp-selection fp-room-info" id="fpSelection_' + container.id + '" aria-live="polite"></p>'
          : '<p class="fp-selection" id="fpSelection_' + container.id + '" aria-live="polite"></p>'
        ) +
        '<p class="fp-safety-notice"><i class="fas fa-triangle-exclamation"></i> This system supports school-level coordination only and does not replace calling emergency services.</p>' +
      '</div>';
  }

  // ── Load SVG ──────────────────────────────────────────────────────────────
  async function loadFloor(floor, planInner, planUrl) {
    if (_svgCache[floor]) {
      planInner.innerHTML = _svgCache[floor];
      return;
    }
    planInner.innerHTML = '<p class="fp-loading">Loading floor plan\u2026</p>';
    try {
      var r = await api.get((planUrl || '/api/floorplans/') + floor);
      var d = await r.json();
      if (!r.ok) { planInner.innerHTML = '<p class="fp-error">Could not load floor plan.</p>'; return; }
      _svgCache[floor] = d.svg;
      planInner.innerHTML = d.svg;
    } catch (_) {
      planInner.innerHTML = '<p class="fp-error">Could not load floor plan.</p>';
    }
  }

  // ── Highlight room ────────────────────────────────────────────────────────
  // Marks every shape of room `roomName` (its data-room value) as selected.
  function highlightRoom(planInner, roomName) {
    planInner.querySelectorAll('[data-room]').forEach(function (el) {
      el.classList.toggle('fp-room-selected', !!roomName && el.getAttribute('data-room') === roomName);
    });
  }

  // ── Wire room clicks ──────────────────────────────────────────────────────
  function wireRoomClicks(planInner, floorKey, floorLabel, selectionEl, opts) {
    // Remove previous listener by cloning (avoids stacking on floor switch)
    var fresh = planInner.cloneNode(true);
    planInner.parentNode.replaceChild(fresh, planInner);

    fresh.addEventListener('click', function (e) {
      var target = e.target.closest('[data-room]');
      if (!target) return;
      var roomLabel = (target.getAttribute('data-room') || '').trim();
      if (!roomLabel) return;
      var locationText = floorLabel + ' \u2014 ' + roomLabel;

      highlightRoom(fresh, roomLabel);

      if (opts.browseOnly) {
        // Browse mode: show room name as an info label
        if (selectionEl) {
          selectionEl.innerHTML =
            '<i class="fas fa-location-dot"></i> ' + esc(locationText);
        }
      } else {
        // Picker mode: show "Selected:" and call onPick
        if (selectionEl) {
          selectionEl.textContent = '\u2714 Selected: ' + locationText;
        }
        if (typeof opts.onPick === 'function') {
          opts.onPick({ floor: floorKey, floorLabel: floorLabel, roomLabel: roomLabel, locationText: locationText });
        }
      }
    });

    return fresh;
  }

  // ── Create an instance ────────────────────────────────────────────────────
  function createInstance(opts) {
    opts = opts || {};
    var container = document.getElementById(opts.containerId);
    if (!container) return null;

    var currentFloor = 'ground';

    buildShell(container, !!opts.browseOnly);

    async function switchFloor(floor) {
      currentFloor = floor;

      // Update tab active state
      container.querySelectorAll('.fp-tab').forEach(function (btn) {
        var active = btn.dataset.floor === floor;
        btn.classList.toggle('fp-tab-active', active);
        btn.setAttribute('aria-selected', String(active));
      });

      var planInner   = container.querySelector('#fpPlanInner_' + container.id);
      var selectionEl = container.querySelector('#fpSelection_' + container.id);
      if (!planInner) return;

      // Clear selection on floor change
      if (selectionEl) selectionEl.textContent = '';

      await loadFloor(floor, planInner, opts.planUrl);

      // After loadFloor, planInner still points to the original node.
      // wireRoomClicks replaces it and returns the fresh node — but we
      // only need the fresh reference internally, so ignore return value.
      var floorLabel = FLOORS.find(function (f) { return f.key === floor; });
      floorLabel = floorLabel ? floorLabel.label : floor;

      planInner = container.querySelector('#fpPlanInner_' + container.id);
      wireRoomClicks(planInner, floor, floorLabel, selectionEl, opts);
    }

    // Tab clicks
    var tabs = container.querySelector('#fpTabs_' + container.id);
    if (tabs) {
      tabs.addEventListener('click', function (e) {
        var btn = e.target.closest('.fp-tab');
        if (btn) switchFloor(btn.dataset.floor);
      });
    }

    switchFloor('ground');

    return { setFloor: switchFloor };
  }

  // ── Singleton-style public API (backward compat) ──────────────────────────
  var _lastInstance = null;

  function init(opts) {
    _lastInstance = createInstance(opts);
    return _lastInstance;
  }

  function setFloor(floor) {
    if (_lastInstance) _lastInstance.setFloor(floor);
  }

  global.SentraFloorPicker = { init: init, setFloor: setFloor, FLOORS: FLOORS };

})(window);
