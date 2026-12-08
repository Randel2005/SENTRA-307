'use strict';

/**
 * src/utils/response-area.js
 *
 * The school's off-campus response area: the boundary inside which (or close to
 * which) responders can respond. Traced from the boundary drawn on the campus
 * satellite map (St. Cecilia's College – Cebu, Minglanilla) and georeferenced
 * against OpenStreetMap streets (accuracy about ±5 m).
 *
 * Served to the browser by GET /api/response-area so the map and the server
 * classify a point the same way.
 */

const NAME = "St. Cecilia's College – Cebu response area";

/** Distance outside the boundary that still counts as "near" (metres). */
const NEAR_METERS = 100;

/** Boundary polygon, [lat, lng] in order (closed implicitly). */
const POLYGON = Object.freeze([
  [10.2452033, 123.7949334], [10.2449542, 123.7949425], [10.2448563, 123.7949153],
  [10.2448207, 123.7948159], [10.2447807, 123.7947752], [10.2446784, 123.7947390],
  [10.2446027, 123.7946893], [10.2445582, 123.7947300], [10.2445138, 123.7947300],
  [10.2443669, 123.7947842], [10.2442513, 123.7948566], [10.2438731, 123.7950012],
  [10.2437619, 123.7950645], [10.2436151, 123.7951821], [10.2435929, 123.7951866],
  [10.2435706, 123.7951188], [10.2435172, 123.7950645], [10.2432414, 123.7951956],
  [10.2430768, 123.7954397], [10.2430323, 123.7955663], [10.2426497, 123.7956974],
  [10.2426141, 123.7955754], [10.2426186, 123.7954759], [10.2425830, 123.7953132],
  [10.2425118, 123.7952273], [10.2424762, 123.7952137], [10.2423561, 123.7952589],
  [10.2423383, 123.7951640], [10.2422493, 123.7949153], [10.2421381, 123.7946893],
  [10.2421248, 123.7946260], [10.2423250, 123.7945085], [10.2427343, 123.7940925],
  [10.2430457, 123.7935817], [10.2430991, 123.7935591], [10.2432281, 123.7939479],
  [10.2433571, 123.7942010], [10.2434060, 123.7943593], [10.2434105, 123.7944316],
  [10.2434505, 123.7944723], [10.2435128, 123.7944361], [10.2436374, 123.7944045],
  [10.2437308, 123.7943457], [10.2438820, 123.7943095], [10.2439755, 123.7942643],
  [10.2443447, 123.7941784], [10.2445004, 123.7941604], [10.2449275, 123.7939886],
  [10.2449497, 123.7941423], [10.2450387, 123.7943276], [10.2450698, 123.7944542],
  [10.2450832, 123.7946667], [10.2451366, 123.7947526], [10.2451499, 123.7948385],
].map(p => Object.freeze(p)));

const ZONES = Object.freeze(['inside', 'near', 'outside']);

// Local flat projection around the area (metres). Good to well under 1 m
// at this size; the boundary itself is only accurate to about ±5 m.
const REF_LAT = POLYGON.reduce((s, p) => s + p[0], 0) / POLYGON.length;
const REF_LNG = POLYGON.reduce((s, p) => s + p[1], 0) / POLYGON.length;
const M_PER_DEG_LAT = 110574;
const M_PER_DEG_LNG = 111320 * Math.cos(REF_LAT * Math.PI / 180);

function toXY(lat, lng) {
  return [(lng - REF_LNG) * M_PER_DEG_LNG, (lat - REF_LAT) * M_PER_DEG_LAT];
}
const POLY_XY = POLYGON.map(([lat, lng]) => toXY(lat, lng));

/** True when (lat, lng) is inside the boundary (ray casting). */
function isInside(lat, lng) {
  const [x, y] = toXY(lat, lng);
  let inside = false;
  for (let i = 0, j = POLY_XY.length - 1; i < POLY_XY.length; j = i++) {
    const [xi, yi] = POLY_XY[i];
    const [xj, yj] = POLY_XY[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Shortest distance in metres from (lat, lng) to the boundary line. */
function distanceToBoundary(lat, lng) {
  const [px, py] = toXY(lat, lng);
  let best = Infinity;
  for (let i = 0, j = POLY_XY.length - 1; i < POLY_XY.length; j = i++) {
    const [ax, ay] = POLY_XY[j];
    const [bx, by] = POLY_XY[i];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(px - (ax + t * dx), py - (ay + t * dy)));
  }
  return best;
}

/**
 * Classifies a point: 'inside' the boundary, 'near' it (outside but within
 * NEAR_METERS) or 'outside'. distance_m is 0 inside, else metres to the line.
 */
function classify(lat, lng) {
  if (isInside(lat, lng)) return { zone: 'inside', distance_m: 0 };
  const d = distanceToBoundary(lat, lng);
  return { zone: d <= NEAR_METERS ? 'near' : 'outside', distance_m: Math.round(d) };
}

/** Validates a coordinate pair from a request. Returns { lat, lng } or throws with a message. */
function parsePoint(lat, lng) {
  const la = Number(lat), ln = Number(lng);
  if (lat === '' || lng === '' || lat === null || lng === null ||
      !Number.isFinite(la) || !Number.isFinite(ln) ||
      la < -90 || la > 90 || ln < -180 || ln > 180) {
    throw new Error('off_campus_lat and off_campus_lng must be a valid latitude and longitude.');
  }
  return { lat: Math.round(la * 1e7) / 1e7, lng: Math.round(ln * 1e7) / 1e7 };
}

/** Payload for GET /api/response-area. */
function describe() {
  return {
    name: NAME,
    near_meters: NEAR_METERS,
    center: [Math.round(REF_LAT * 1e7) / 1e7, Math.round(REF_LNG * 1e7) / 1e7],
    polygon: POLYGON,
  };
}

module.exports = { NAME, NEAR_METERS, POLYGON, ZONES, isInside, distanceToBoundary, classify, parsePoint, describe };
