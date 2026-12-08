'use strict';

/**
 * src/utils/pin-address.js
 *
 * Turns a pin on the Off Campus map into a readable address, e.g.
 *   "Gimenez Street, near JTB Fuel Station, Minglanilla"
 *   "Corner of Gimenez Street and Ward 2 Road, about 30 m west of JTB Fuel Station, Minglanilla"
 *   "At Gaisano Grand Mall Minglanilla, Natalio Bacalso Avenue (National Highway)"
 * so a reporter does not have to type it.
 *
 * Works offline from area-places.json (streets and landmarks around the school,
 * from OpenStreetMap; rebuild it with scripts/build-area-places.js). Outside
 * that area it falls back to distance and direction from the school.
 */

const DATA = require('./area-places.json');

const MAX_ADDRESS = 255;          // incidents.place_text column limit
const ON_STREET_M = 30;           // "Gimenez Street"
const OFF_STREET_M = 80;          // "Off Gimenez Street"
const CORNER_M = 20;              // two streets this close → "Corner of A and B"
const LANDMARK_M = 200;           // landmarks considered
const NEAR_LANDMARK_M = 25;       // "near X" instead of "about 40 m north of X"
const COVERAGE_MARGIN_M = 50;     // how far past the data's bounds it is still trusted

// Local flat projection around the school (metres).
const REF_LAT = DATA.school.point[0];
const REF_LNG = DATA.school.point[1];
const M_PER_DEG_LAT = 110574;
const M_PER_DEG_LNG = 111320 * Math.cos(REF_LAT * Math.PI / 180);
const toXY = ([lat, lng]) => [(lng - REF_LNG) * M_PER_DEG_LNG, (lat - REF_LAT) * M_PER_DEG_LAT];

/** Nearest point on segment a–b to p: { d, x, y }. */
function nearestOnSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  const x = a[0] + t * dx, y = a[1] + t * dy;
  return { d: Math.hypot(p[0] - x, p[1] - y), x, y };
}

function insideRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function ringArea(ring) {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return Math.abs(s / 2);
}

// Prepared once: everything in metres.
const STREETS = DATA.streets.map(s => ({ name: s.name, lines: s.lines.map(l => l.map(toXY)) }));
const PLACES = DATA.places.map(p => {
  const ring = p.polygon ? p.polygon.map(toXY) : null;
  return { name: p.name, weight: p.weight, point: toXY(p.point), ring, area: ring ? ringArea(ring) : 0 };
});
const [MIN_XY, MAX_XY] = [toXY(DATA.bounds[0]), toXY(DATA.bounds[1])];

const DIRECTIONS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
/** Compass direction of `to` as seen from `from` (both in metres). */
function direction(from, to) {
  const deg = (Math.atan2(to[0] - from[0], to[1] - from[1]) * 180 / Math.PI + 360) % 360;
  return DIRECTIONS[Math.round(deg / 45) % 8];
}

function roundDistance(m) {
  if (m >= 1000) return `${(Math.round(m / 100) / 10).toFixed(1)} km`;
  return `${Math.max(10, Math.round(m / 10) * 10)} m`;
}

/** Distance and nearest point from p to a place (0 inside a polygon). */
function placeDistance(p, place) {
  if (!place.ring) return { d: Math.hypot(p[0] - place.point[0], p[1] - place.point[1]), x: place.point[0], y: place.point[1] };
  let best = { d: Infinity, x: 0, y: 0 };
  for (let i = 0, j = place.ring.length - 1; i < place.ring.length; j = i++) {
    const n = nearestOnSegment(p, place.ring[j], place.ring[i]);
    if (n.d < best.d) best = n;
  }
  return best;
}

function streetDistance(p, street) {
  let best = Infinity;
  for (const line of street.lines) {
    for (let i = 1; i < line.length; i++) best = Math.min(best, nearestOnSegment(p, line[i - 1], line[i]).d);
  }
  return best;
}

function covered(p) {
  return p[0] >= MIN_XY[0] - COVERAGE_MARGIN_M && p[0] <= MAX_XY[0] + COVERAGE_MARGIN_M &&
         p[1] >= MIN_XY[1] - COVERAGE_MARGIN_M && p[1] <= MAX_XY[1] + COVERAGE_MARGIN_M;
}

function withTown(text) {
  return new RegExp(`\\b${DATA.town}\\b`, 'i').test(text) ? text : `${text}, ${DATA.town}`;
}

function finish(text) {
  const t = text.charAt(0).toUpperCase() + text.slice(1);
  return t.length > MAX_ADDRESS ? t.slice(0, MAX_ADDRESS - 1) + '…' : t;
}

/** Direction and distance from the school, for pins outside the mapped area. */
function fromSchool(p) {
  const d = Math.hypot(p[0], p[1]);
  return { address: finish(`About ${roundDistance(d)} ${direction([0, 0], p)} of ${DATA.school.name}`), street: null, landmark: null };
}

/**
 * Describes where (lat, lng) is.
 * Returns { address, street, landmark }: street / landmark are the names used, or null.
 */
function describePoint(lat, lng) {
  const p = toXY([lat, lng]);
  if (!covered(p)) return fromSchool(p);

  // Inside a mapped area (a mall, a school, a subdivision)? The smallest one wins.
  let container = null;
  for (const pl of PLACES) {
    if (pl.ring && insideRing(p, pl.ring) && (!container || pl.area < container.area)) container = pl;
  }

  const streets = STREETS.map(s => ({ name: s.name, d: streetDistance(p, s) })).sort((a, b) => a.d - b.d);
  const [s1, s2] = streets;

  // Best nearby landmark: close and well known beats closer and obscure.
  let landmark = null;
  for (const pl of PLACES) {
    if (pl === container) continue;
    const n = placeDistance(p, pl);
    if (n.d > LANDMARK_M) continue;
    const score = Math.max(n.d, 5) / pl.weight;
    if (!landmark || score < landmark.score) landmark = { place: pl, d: n.d, from: [n.x, n.y], score };
  }

  const parts = [];
  let streetUsed = null;
  if (container) {
    parts.push(`At ${container.name}`);
    if (s1 && s1.d <= OFF_STREET_M) { parts.push(s1.name); streetUsed = s1.name; }
  } else {
    if (s1 && s2 && s1.d <= CORNER_M && s2.d <= CORNER_M) {
      parts.push(`Corner of ${s1.name} and ${s2.name}`);
      streetUsed = s1.name;
    } else if (s1 && s1.d <= ON_STREET_M) {
      parts.push(s1.name);
      streetUsed = s1.name;
    } else if (s1 && s1.d <= OFF_STREET_M) {
      parts.push(`Off ${s1.name}`);
      streetUsed = s1.name;
    }
    if (landmark) {
      parts.push(landmark.d <= NEAR_LANDMARK_M
        ? `near ${landmark.place.name}`
        : `about ${roundDistance(landmark.d)} ${direction(landmark.from, p)} of ${landmark.place.name}`);
    }
  }
  if (!parts.length) return fromSchool(p);

  return {
    address: finish(withTown(parts.join(', '))),
    street: streetUsed,
    landmark: container ? container.name : landmark ? landmark.place.name : null,
  };
}

module.exports = { describePoint, MAX_ADDRESS, SOURCE: DATA.source };
