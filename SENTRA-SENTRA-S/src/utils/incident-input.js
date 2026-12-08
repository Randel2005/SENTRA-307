'use strict';

/**
 * src/utils/incident-input.js
 *
 * Checks and normalizes the fields of a new incident report, shared by
 * POST /api/incidents (signed-in reporters) and POST /api/public/report
 * (the landing page, no account).
 *
 * parseIncidentInput(body, { today }) returns either
 *   { error, status }                       — reject with this status and message
 *   { value }                               — the normalized fields:
 *     category_id, incident_date, incident_time, description,
 *     location_type ('On Campus' | 'Off Campus'), location_text,
 *     campus_location_id, floor_label, room_label,       (On Campus only)
 *     place_text, school_connection, pin                 (Off Campus only)
 *     location_label — readable location for notifications
 *
 * Off campus: the optional map pin is checked and classified here (inside /
 * near / outside the response area), never trusted from the client; a blank
 * address is filled in from the pin, and the address is the location text.
 */

const db = require('../repositories/db');
const responseArea = require('./response-area');
const pinAddress = require('./pin-address');

const VALID_FLOOR_LABELS = ['Ground Floor', '2nd Floor', '3rd Floor', '4th Floor', '5th Floor', '6th Floor'];

const present = v => v !== undefined && v !== null && v !== '';
const fail = (status, error) => ({ status, error });

function parseIncidentInput(body, { today }) {
  const {
    category_id, incident_date, incident_time,
    location_text, campus_location_id, description,
    location_type, place_text, school_connection,
    floor_label, room_label,
    off_campus_lat, off_campus_lng,
  } = body || {};

  const locType = location_type === 'Off Campus' ? 'Off Campus' : 'On Campus';
  const offCampus = locType === 'Off Campus';

  // Optional off-campus pin: both coordinates or neither.
  let pin = null;
  if (offCampus && (present(off_campus_lat) || present(off_campus_lng))) {
    if (!present(off_campus_lat) || !present(off_campus_lng)) {
      return fail(400, 'off_campus_lat and off_campus_lng must be sent together.');
    }
    try {
      pin = responseArea.parsePoint(off_campus_lat, off_campus_lng);
    } catch (err) {
      return fail(400, err.message);
    }
    Object.assign(pin, responseArea.classify(pin.lat, pin.lng));
  }

  // Off campus, the address may be left blank when there is a pin: it is
  // filled in from the pin. There is no Location Description off campus
  // (it is for On Campus only), so the address is also the location text.
  let placeText = offCampus ? String(place_text || '').trim() : null;
  if (offCampus && !placeText && pin) placeText = pinAddress.describePoint(pin.lat, pin.lng).address;
  const schoolConn = offCampus ? String(school_connection || '').trim().slice(0, 1000) : null;
  if (offCampus && !placeText) {
    return fail(400, 'place_text (address/place name) or a map pin is required for off-campus incidents.');
  }
  const locationText = offCampus ? placeText : String(location_text || '').trim();

  const descriptionText = String(description || '').trim();
  if (!category_id || !incident_date || !incident_time || !locationText || !descriptionText) {
    return fail(400, 'category_id, incident_date, incident_time, location_text, and description are required.');
  }

  if (incident_date > today) {
    return fail(422, 'Incident date cannot be in the future.');
  }

  const category = db.prepare('SELECT id, is_active FROM incident_categories WHERE id = ?').get(parseInt(category_id, 10));
  if (!category) return fail(400, 'Invalid category.');
  if (!category.is_active) return fail(400, 'Selected category is not active.');

  if (campus_location_id) {
    const loc = db.prepare('SELECT id FROM campus_locations WHERE id = ? AND is_active = 1').get(parseInt(campus_location_id, 10));
    if (!loc) return fail(400, 'Invalid or inactive campus location.');
  }

  // The floor plan picker (like the campus location) applies on campus only.
  const cleanFloorLabel = !offCampus && floor_label ? String(floor_label).trim().slice(0, 80) : null;
  if (cleanFloorLabel && !VALID_FLOOR_LABELS.includes(cleanFloorLabel)) {
    return fail(400, `Invalid floor_label "${cleanFloorLabel}". Must be one of: ${VALID_FLOOR_LABELS.join(', ')}.`);
  }
  const cleanRoomLabel = !offCampus && room_label ? String(room_label).trim().slice(0, 120) : null;

  // Readable location for notifications
  let locationLabel = locationText;
  if (cleanFloorLabel && cleanRoomLabel) locationLabel = `${cleanFloorLabel} — ${cleanRoomLabel}`;
  else if (cleanFloorLabel) locationLabel = cleanFloorLabel;
  else if (offCampus) {
    const zoneNote = !pin ? ''
      : pin.zone === 'inside' ? ' (inside response area)'
      : pin.zone === 'near'   ? ` (near response area, ${pin.distance_m} m outside)`
      : ` (OUTSIDE response area, ${pin.distance_m} m away)`;
    locationLabel = `Off Campus: ${placeText}${zoneNote}`;
  }

  return {
    value: {
      category_id:        parseInt(category_id, 10),
      incident_date,
      incident_time,
      description:        descriptionText,
      location_type:      locType,
      location_text:      locationText,
      campus_location_id: !offCampus && campus_location_id ? parseInt(campus_location_id, 10) : null,
      floor_label:        cleanFloorLabel,
      room_label:         cleanRoomLabel,
      place_text:         placeText,
      school_connection:  schoolConn,
      pin,
      location_label:     locationLabel,
    },
  };
}

/** Fields for incidentSvc.create() from a parsed input (plus the caller's own). */
function incidentRecord(v) {
  return {
    category_id:           v.category_id,
    incident_date:         v.incident_date,
    incident_time:         v.incident_time,
    location_text:         v.location_text,
    campus_location_id:    v.campus_location_id,
    description:           v.description,
    location_type:         v.location_type,
    place_text:            v.place_text,
    school_connection:     v.school_connection,
    floor_label:           v.floor_label,
    room_label:            v.room_label,
    off_campus_lat:        v.pin ? v.pin.lat : null,
    off_campus_lng:        v.pin ? v.pin.lng : null,
    off_campus_zone:       v.pin ? v.pin.zone : null,
    off_campus_distance_m: v.pin ? v.pin.distance_m : null,
  };
}

module.exports = { parseIncidentInput, incidentRecord, VALID_FLOOR_LABELS };
