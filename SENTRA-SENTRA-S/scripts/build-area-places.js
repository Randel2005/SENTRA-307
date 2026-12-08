'use strict';
/**
 * scripts/build-area-places.js
 *
 * Builds src/utils/area-places.json, the offline list of named streets and
 * landmarks around St. Cecilia's College – Cebu that the Off Campus map uses to
 * turn a dropped pin into an address ("Gimenez Street, near JTB Fuel Station,
 * Minglanilla"). No map service is called when someone reports an incident.
 *
 * Input: an OpenStreetMap XML extract of the area, e.g. from
 *   https://api.openstreetmap.org/api/0.6/map?bbox=123.7905,10.2405,123.7995,10.2470
 * (min lon, min lat, max lon, max lat). Save it, then run:
 *   node scripts/build-area-places.js path/to/area.osm
 *
 * The data is © OpenStreetMap contributors, available under the ODbL; the map
 * credits it. Re-run this when streets or landmarks change.
 */

const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'src', 'utils', 'area-places.json');
const SCHOOL_OSM_NAME = "St. Cecilia's College - Cebu";
const SCHOOL_NAME = "St. Cecilia's College – Cebu";
const TOWN = 'Minglanilla';

/** Street names people use, where the map's official name is less familiar. */
const STREET_ALIASES = {
  'Natalio Bacalso Avenue': 'Natalio Bacalso Avenue (National Highway)',
};

const STRONG = 1.5, NORMAL = 1, WEAK = 0.8, SCHOOL = 2;

/** How useful a named feature is as a landmark; 0 = leave it out. */
function landmarkWeight(t) {
  if (/cecilia/i.test(t.name)) return SCHOOL;
  const a = t.amenity, s = t.shop, b = t.building, l = t.leisure;
  if (['school', 'college', 'university', 'kindergarten', 'place_of_worship', 'townhall', 'police',
       'fire_station', 'hospital', 'marketplace', 'fuel'].includes(a)) return STRONG;
  if (['mall', 'supermarket', 'department_store'].includes(s)) return STRONG;
  if (['civic', 'school', 'church'].includes(b)) return STRONG;
  if (t.landuse === 'residential' || t.place === 'square') return STRONG;
  if (['park', 'stadium', 'sports_centre'].includes(l)) return STRONG;
  if (['bank', 'pharmacy', 'clinic', 'doctors', 'health_post', 'fast_food', 'restaurant', 'cafe',
       'community_centre', 'post_office', 'library'].includes(a)) return NORMAL;
  if (t.healthcare) return NORMAL;
  if (s) return NORMAL;
  if (['hotel', 'hostel', 'guest_house'].includes(t.tourism)) return NORMAL;
  if (b === 'commercial' || b === 'retail') return NORMAL;
  if (l === 'pitch') return WEAK;
  if (b) return WEAK;
  return 0;
}

// ── OSM XML (the API's flat format; no XML library needed) ──────────────────
function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()];
  });
}
function attrs(s) {
  const o = {};
  for (const m of s.matchAll(/(\w+)="([^"]*)"/g)) o[m[1]] = decode(m[2]);
  return o;
}
function tags(body) {
  const o = {};
  for (const m of (body || '').matchAll(/<tag\s+k="([^"]*)"\s+v="([^"]*)"\s*\/>/g)) o[decode(m[1])] = decode(m[2]);
  return o;
}
/** Plain letters for Roman-numeral symbols (Ward Ⅱ → Ward II) and tidy spacing. */
function cleanName(n) {
  return n.replace(/Ⅰ/g, 'I').replace(/Ⅱ/g, 'II').replace(/Ⅲ/g, 'III').replace(/Ⅳ/g, 'IV')
    .replace(/\s+/g, ' ').trim();
}

/** Brand-only names get what they are ("Flying V" → "Flying V gas station"). */
const KIND_NOUNS = [
  [t => t.amenity === 'fuel',       /fuel|gas|station|petron|shell|caltex/i, 'gas station'],
  [t => t.amenity === 'pharmacy',   /pharma|drug|botika/i,                    'Pharmacy'],
  [t => t.shop === 'pawnbroker',    /pawn/i,                                  'Pawnshop'],
  [t => t.amenity === 'cafe',       /caf[eé]|coffee|tea/i,                    'café'],
];
function landmarkName(t) {
  const name = cleanName(t.name);
  for (const [is, has, noun] of KIND_NOUNS) if (is(t) && !has.test(name)) return `${name} ${noun}`;
  return name;
}
const r6 = v => Math.round(v * 1e6) / 1e6;

function main() {
  const src = process.argv[2];
  if (!src) {
    console.error('Usage: node scripts/build-area-places.js path/to/area.osm');
    process.exit(1);
  }
  const xml = fs.readFileSync(src, 'utf8');

  const b = xml.match(/<bounds\s([^>]*)\/>/);
  if (!b) throw new Error('No <bounds> in the OSM file.');
  const ba = attrs(b[1]);
  const bounds = [[+ba.minlat, +ba.minlon], [+ba.maxlat, +ba.maxlon]];

  const nodes = new Map();
  const places = [];
  for (const m of xml.matchAll(/<node\s([^>]*?)(?:\/>|>([\s\S]*?)<\/node>)/g)) {
    const a = attrs(m[1]);
    const p = [+a.lat, +a.lon];
    nodes.set(a.id, p);
    const t = tags(m[2]);
    if (!t.name) continue;
    const w = landmarkWeight(t);
    if (w) places.push({ name: landmarkName(t), weight: w, point: p.map(r6), polygon: null });
  }

  const streets = new Map();
  let school = null;
  for (const m of xml.matchAll(/<way\s([^>]*?)>([\s\S]*?)<\/way>/g)) {
    const t = tags(m[2]);
    if (!t.name) continue;
    const refs = [...m[2].matchAll(/<nd\s+ref="(\d+)"\s*\/>/g)].map(x => x[1]);
    const pts = refs.map(r => nodes.get(r)).filter(Boolean);
    if (pts.length < 2) continue;
    const name = cleanName(t.name);
    if (t.highway) {
      const display = STREET_ALIASES[name] || name;
      if (!streets.has(display)) streets.set(display, []);
      streets.get(display).push(pts.map(p => p.map(r6)));
      continue;
    }
    const w = landmarkWeight(t);
    if (!w) continue;
    const closed = refs.length > 3 && refs[0] === refs[refs.length - 1];
    const ring = closed ? pts.slice(0, -1) : pts;
    const c = [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
    const place = { name: landmarkName(t), weight: w, point: c.map(r6), polygon: closed ? ring.map(p => p.map(r6)) : null };
    places.push(place);
    if (t.name === SCHOOL_OSM_NAME) school = c.map(r6);
  }
  if (!school) throw new Error(`"${SCHOOL_OSM_NAME}" not found in the OSM file.`);

  // The same landmark mapped twice close together (a fuel station's lot and
  // its forecourt, a school's grounds and its building): keep the better one.
  const mPerLng = 111320 * Math.cos(school[0] * Math.PI / 180);
  const dist = (p, q) => Math.hypot((p[0] - q[0]) * 110574, (p[1] - q[1]) * mPerLng);
  const area = pl => (pl.polygon ? Math.abs(pl.polygon.reduce((s, p, i, r) => {
    const q = r[(i + 1) % r.length];
    return s + (p[1] * q[0] - q[1] * p[0]);
  }, 0)) : 0);
  places.sort((x, y) => y.weight - x.weight || area(y) - area(x));
  const kept = [];
  for (const pl of places) {
    if (kept.some(k => k.name.toLowerCase() === pl.name.toLowerCase() && dist(k.point, pl.point) < 80)) continue;
    kept.push(pl);
  }
  kept.sort((x, y) => x.name.localeCompare(y.name));

  const out = {
    source: '© OpenStreetMap contributors, ODbL (openstreetmap.org/copyright)',
    built_from: path.basename(src),
    town: TOWN,
    school: { name: SCHOOL_NAME, point: school },
    bounds,
    streets: [...streets.entries()].sort((x, y) => x[0].localeCompare(y[0])).map(([name, lines]) => ({ name, lines })),
    places: kept,
  };
  fs.writeFileSync(OUT, JSON.stringify(out) + '\n');
  console.log(`Wrote ${path.relative(process.cwd(), OUT)}: ${out.streets.length} streets, ${out.places.length} landmarks.`);
}

main();
