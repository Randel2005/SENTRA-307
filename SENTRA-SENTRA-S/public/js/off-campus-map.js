/**
 * public/js/off-campus-map.js
 * Off Campus map for the incident submission form.
 *
 * Shows a satellite map zoomed to the school's response area (red line, from
 * GET /api/response-area). The reporter may click the map to drop a pin where
 * the incident happened; the form then says whether the pin is inside, near or
 * outside the response area. The server repeats the check on submit and stores
 * its own result, so this one is only for immediate feedback.
 *
 * Each new pin is also looked up (GET /api/response-area/place) to get a
 * readable address near it, which the form fills in for the reporter.
 *
 * Needs Leaflet (/vendor/leaflet/leaflet.js) and api.js.
 *
 * Exposes window.SentraOffCampusMap:
 *   show(opts)  — build the map on first call (the container must be visible),
 *                 then resize it and, with no pin, zoom back to the boundary.
 *                 opts: { containerId, statusId, clearBtnId, onChange(pin|null),
 *                         onAddress(address|null, pin) — after each lookup,
 *                         apiBase — where the area and lookups load from
 *                                   (default '/api/response-area'; the landing
 *                                   page uses '/api/public/response-area') }
 *   getPin()    — { lat, lng, zone, distance_m, address? } or null
 *   clearPin()  — remove the pin
 */
'use strict';

(function (global) {

  var IMAGERY = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
  var ROADS   = 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}';
  var PLACES  = 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}';
  // Credits the imagery and address data require (Esri terms, OpenStreetMap ODbL).
  // Shown as one small line under the map instead of a bar on top of it.
  var ATTRIBUTION = 'Imagery &copy; Esri, Maxar, Earthstar Geographics, and the GIS User Community' +
    ' &middot; Addresses &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';

  var BOUNDARY_STYLE = { color: '#e00000', weight: 4, opacity: 0.95, fill: true, fillColor: '#e00000', fillOpacity: 0.06 };

  var _opts = {};
  var _map = null;
  var _boundary = null;   // L.Polygon
  var _area = null;       // { polygon, near_meters, name }
  var _marker = null;
  var _pin = null;
  var _initPromise = null;
  var _lookupSeq = 0;     // drops answers for a pin that has since moved

  function apiBase() { return _opts.apiBase || '/api/response-area'; }

  // ── Geometry (same method as src/utils/response-area.js) ─────────────────
  var _ref = null;
  function toXY(lat, lng) {
    return [(lng - _ref.lng) * _ref.mLng, (lat - _ref.lat) * 110574];
  }
  function prepareGeometry(polygon) {
    var lat = 0, lng = 0;
    polygon.forEach(function (p) { lat += p[0]; lng += p[1]; });
    lat /= polygon.length; lng /= polygon.length;
    _ref = { lat: lat, lng: lng, mLng: 111320 * Math.cos(lat * Math.PI / 180) };
    _ref.poly = polygon.map(function (p) { return toXY(p[0], p[1]); });
  }
  function isInside(lat, lng) {
    var pt = toXY(lat, lng), x = pt[0], y = pt[1], poly = _ref.poly, inside = false;
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function distanceToBoundary(lat, lng) {
    var pt = toXY(lat, lng), poly = _ref.poly, best = Infinity;
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var ax = poly[j][0], ay = poly[j][1], dx = poly[i][0] - ax, dy = poly[i][1] - ay;
      var len2 = dx * dx + dy * dy;
      var t = len2 ? Math.max(0, Math.min(1, ((pt[0] - ax) * dx + (pt[1] - ay) * dy) / len2)) : 0;
      best = Math.min(best, Math.hypot(pt[0] - (ax + t * dx), pt[1] - (ay + t * dy)));
    }
    return best;
  }
  function classify(lat, lng) {
    if (isInside(lat, lng)) return { zone: 'inside', distance_m: 0 };
    var d = distanceToBoundary(lat, lng);
    return { zone: d <= _area.near_meters ? 'near' : 'outside', distance_m: Math.round(d) };
  }

  // ── Status line under the map ─────────────────────────────────────────────
  function renderStatus() {
    var el = document.getElementById(_opts.statusId);
    var clearBtn = document.getElementById(_opts.clearBtnId);
    if (clearBtn) clearBtn.classList.toggle('u-hidden', !_pin);
    if (!el) return;
    el.classList.remove('oc-pin-inside', 'oc-pin-near', 'oc-pin-outside');
    if (!_pin) {
      el.innerHTML = '<i class="fas fa-hand-pointer"></i> Click the map to mark where it happened (optional).';
      return;
    }
    var near = _area ? _area.near_meters : 100;
    if (_pin.zone === 'inside') {
      el.classList.add('oc-pin-inside');
      el.innerHTML = '<i class="fas fa-circle-check"></i> Inside the response area. School responders can respond here.';
    } else if (_pin.zone === 'near') {
      el.classList.add('oc-pin-near');
      el.innerHTML = '<i class="fas fa-circle-exclamation"></i> Near the response area (about ' + _pin.distance_m +
        ' m outside the red line, within ' + near + ' m). School responders may still respond.';
    } else {
      el.classList.add('oc-pin-outside');
      el.innerHTML = '<i class="fas fa-triangle-exclamation"></i> Outside the response area (about ' + _pin.distance_m +
        ' m from the red line). School responders may not be able to respond here. ' +
        'If someone is in danger, call emergency services.';
    }
  }

  function notify() {
    renderStatus();
    if (typeof _opts.onChange === 'function') _opts.onChange(_pin ? Object.assign({}, _pin) : null);
  }

  // ── Address near the pin ──────────────────────────────────────────────────
  async function lookupAddress() {
    var pin = _pin;
    var seq = ++_lookupSeq;
    if (!pin) return;
    var address = null;
    try {
      var r = await api.get(apiBase() + '/place?lat=' + encodeURIComponent(pin.lat) +
        '&lng=' + encodeURIComponent(pin.lng));
      if (r.ok) {
        var d = await r.json();
        if (d && typeof d.address === 'string' && d.address) address = d.address;
      }
    } catch (_) { address = null; }
    if (seq !== _lookupSeq || pin !== _pin) return;   // a newer pin, or none, replaced it
    if (address) pin.address = address;
    if (typeof _opts.onAddress === 'function') _opts.onAddress(address, Object.assign({}, pin));
  }

  // ── Pin ───────────────────────────────────────────────────────────────────
  function setPin(lat, lng) {
    var c = classify(lat, lng);
    _pin = { lat: Math.round(lat * 1e7) / 1e7, lng: Math.round(lng * 1e7) / 1e7, zone: c.zone, distance_m: c.distance_m };
    if (!_marker) {
      _marker = L.marker([lat, lng], { draggable: true, keyboard: true, title: 'Incident location (drag to adjust)' });
      _marker.on('dragend', function () {
        var p = _marker.getLatLng();
        setPin(p.lat, p.lng);
      });
      _marker.addTo(_map);
    } else {
      _marker.setLatLng([lat, lng]);
    }
    notify();
    lookupAddress();
  }

  function clearPin() {
    if (_marker && _map) _map.removeLayer(_marker);
    _marker = null;
    _pin = null;
    _lookupSeq++;
    notify();
  }

  function fitBoundary() {
    if (_map && _boundary) _map.fitBounds(_boundary.getBounds(), { padding: [24, 24] });
  }

  // ── Map controls ──────────────────────────────────────────────────────────
  function addControls() {
    var Legend = L.Control.extend({
      options: { position: 'bottomleft' },
      onAdd: function () {
        var div = L.DomUtil.create('div', 'oc-legend');
        div.innerHTML = '<span class="oc-legend-line" aria-hidden="true"></span> Response area';
        div.title = 'Responders cover incidents inside or near (within ' + _area.near_meters + ' m) the red line.';
        return div;
      },
    });
    var Recenter = L.Control.extend({
      options: { position: 'topleft' },
      onAdd: function () {
        var wrap = L.DomUtil.create('div', 'leaflet-bar');
        var a = L.DomUtil.create('a', 'oc-recenter', wrap);
        a.href = '#';
        a.title = 'Show the whole response area';
        a.setAttribute('role', 'button');
        a.setAttribute('aria-label', 'Show the whole response area');
        a.innerHTML = '<i class="fas fa-expand"></i>';
        L.DomEvent.disableClickPropagation(wrap);
        L.DomEvent.on(a, 'click', function (e) { L.DomEvent.preventDefault(e); fitBoundary(); });
        return wrap;
      },
    });
    new Legend().addTo(_map);
    new Recenter().addTo(_map);
  }

  // ── Build ─────────────────────────────────────────────────────────────────
  function showError(container, msg) {
    container.innerHTML = '<p class="oc-map-error"><i class="fas fa-map"></i> ' + msg + '</p>';
  }

  function showCredits(container) {
    var credits = document.createElement('p');
    credits.className = 'oc-map-credits';
    credits.innerHTML = ATTRIBUTION;   // fixed text from this file
    (container.closest('.off-campus-map-wrap') || container).insertAdjacentElement('afterend', credits);
  }

  async function build() {
    var container = document.getElementById(_opts.containerId);
    if (!container) return;
    if (typeof L === 'undefined') {
      showError(container, 'The map could not be loaded. Type the address below.');
      return;
    }
    try {
      var r = await api.get(apiBase());
      _area = await r.json();
      if (!r.ok || !_area || !Array.isArray(_area.polygon) || _area.polygon.length < 3) throw new Error('bad area');
    } catch (_) {
      showError(container, 'The response area could not be loaded. Type the address below.');
      _area = null;
      return;
    }
    prepareGeometry(_area.polygon);

    _map = L.map(container, { scrollWheelZoom: false, zoomSnap: 0.25, attributionControl: false });
    L.tileLayer(IMAGERY, { maxZoom: 20, maxNativeZoom: 19 }).addTo(_map);
    showCredits(container);
    L.tileLayer(ROADS,   { maxZoom: 20, maxNativeZoom: 19 }).addTo(_map);
    L.tileLayer(PLACES,  { maxZoom: 20, maxNativeZoom: 19 }).addTo(_map);

    _boundary = L.polygon(_area.polygon, BOUNDARY_STYLE).addTo(_map);
    _boundary.bindTooltip(_area.name || 'Response area', { sticky: true });
    // Clicks on the shaded area bubble up to the map's click handler below.

    addControls();
    fitBoundary();

    _map.on('click', function (e) { setPin(e.latlng.lat, e.latlng.lng); });
    // Wheel-zoom only once the user is working with the map, so scrolling the form doesn't zoom it.
    _map.on('focus click', function () { _map.scrollWheelZoom.enable(); });
    _map.on('mouseout blur', function () { _map.scrollWheelZoom.disable(); });

    var clearBtn = document.getElementById(_opts.clearBtnId);
    if (clearBtn) clearBtn.addEventListener('click', function () { clearPin(); });

    renderStatus();
  }

  // ── Public API ────────────────────────────────────────────────────────────
  async function show(opts) {
    if (opts) _opts = Object.assign({}, _opts, opts);
    if (!_initPromise) _initPromise = build();
    await _initPromise;
    if (!_map) return;
    _map.invalidateSize();
    if (!_pin) fitBoundary();
  }

  function getPin() { return _pin ? Object.assign({}, _pin) : null; }

  global.SentraOffCampusMap = { show: show, getPin: getPin, clearPin: clearPin };

})(window);
