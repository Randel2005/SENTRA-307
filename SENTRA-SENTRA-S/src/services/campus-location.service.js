'use strict';

const repo = require('../repositories/campus-location.repository');

const FLOOR_LABEL_MAX = 50;

class CampusLocationError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * Validates an optional floor label. Returns the trimmed label, or null when it
 * is missing or blank. Throws CampusLocationError(400) for a non-string or an
 * over-long value.
 */
function normalizeFloorLabel(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new CampusLocationError(400, 'floor_label must be a string.');
  }
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.length > FLOOR_LABEL_MAX) {
    throw new CampusLocationError(400, `floor_label must be at most ${FLOOR_LABEL_MAX} characters.`);
  }
  return trimmed;
}

function findAll()         { return repo.findAll(); }
function findAllActive()   { return repo.findAllActive(); }
function findById(id)      { return repo.findById(id); }

function create(data) {
  return repo.create({ ...data, floor_label: normalizeFloorLabel(data.floor_label) });
}

function update(id, fields) {
  const clean = { ...fields };
  if (clean.floor_label !== undefined) clean.floor_label = normalizeFloorLabel(clean.floor_label);
  return repo.update(id, clean);
}

module.exports = {
  findAll, findAllActive, findById, create, update,
  normalizeFloorLabel, CampusLocationError, FLOOR_LABEL_MAX,
};
