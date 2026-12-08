'use strict';

const db = require('./db');

const COLS = 'id, name, description, floor_label, coord_x, coord_y, is_active, created_at';

function findAll() {
  return db.prepare(`
    SELECT ${COLS} FROM campus_locations
    ORDER BY floor_label ASC NULLS LAST, name ASC
  `).all();
}

function findAllActive() {
  return db.prepare(`
    SELECT ${COLS} FROM campus_locations
    WHERE is_active = 1
    ORDER BY floor_label ASC NULLS LAST, name ASC
  `).all();
}

function findById(id) {
  return db.prepare(`
    SELECT ${COLS} FROM campus_locations WHERE id = ?
  `).get(id);
}

function create({ name, description, floor_label, coord_x, coord_y, created_by }) {
  return db.prepare(`
    INSERT INTO campus_locations (name, description, floor_label, coord_x, coord_y, created_by)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    name,
    description ?? null,
    floor_label ?? null,
    coord_x     ?? null,
    coord_y     ?? null,
    created_by  ?? null,
  );
}

function update(id, fields) {
  const setClauses = [];
  const params     = [];

  if (fields.name        !== undefined) { setClauses.push('name = ?');        params.push(fields.name);        }
  if (fields.description !== undefined) { setClauses.push('description = ?'); params.push(fields.description); }
  if (fields.floor_label !== undefined) { setClauses.push('floor_label = ?'); params.push(fields.floor_label); }
  if (fields.coord_x     !== undefined) { setClauses.push('coord_x = ?');     params.push(fields.coord_x);     }
  if (fields.coord_y     !== undefined) { setClauses.push('coord_y = ?');     params.push(fields.coord_y);     }
  if (fields.is_active   !== undefined) { setClauses.push('is_active = ?');   params.push(fields.is_active);   }

  if (setClauses.length === 0) return { changes: 0 };

  params.push(id);
  return db.prepare(`
    UPDATE campus_locations SET ${setClauses.join(', ')} WHERE id = ?
  `).run(...params);
}

module.exports = { findAll, findAllActive, findById, create, update };
