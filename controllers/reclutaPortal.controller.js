// backend/controllers/reclutaPortal.controller.js — mounted at /api/guest-portal/recluta
// Guests with the "Recluta" profile register candidates from Baby Cloud → Inicio:
//   GET  /registros       → their registers (newest first), for the table
//   POST /registros       → a new register
//   GET  /registros/:id   → one of their registers
//   PUT  /registros/:id   → update one of their registers
// Each Recluta only sees and changes its own registers. Fields are checked with
// services/reclutaForm.js. Saved in recluta_registros (migration step 19).

import pool from '../db.js';
import { validateRecluta } from '../services/reclutaForm.js';
import { logCreate, logUpdate } from '../services/activityLogger.js';

/** The logged-in guest's row, only if it is an enabled Recluta profile */
const currentRecluta = async (req, res) => {
  const sessionGuest = req.session?.guest;
  if (!sessionGuest) { res.status(401).json({ message: 'Unauthorized' }); return null; }
  const [rows] = await pool.query(
    'SELECT id, username, mail, profile, enabled, codigo FROM guests WHERE id = ?', [sessionGuest.id]
  );
  const g = rows[0];
  if (!g || Number(g.enabled) === 0) { res.status(401).json({ message: 'Unauthorized' }); return null; }
  if (g.profile !== 'recluta') { res.status(403).json({ message: 'Disponible solo para cuentas con perfil Recluta' }); return null; }
  return g;
};

const parse = (v) => {
  if (!v) return {};
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return {}; }
};

const toRegistro = (r) => ({ id: r.id, data: parse(r.data), created_at: r.created_at, updated_at: r.updated_at });
const quien = (g) => `${g.username} (Recluta${g.codigo ? ` ${g.codigo}` : ''})`;

export const listRegistros = async (req, res) => {
  try {
    const g = await currentRecluta(req, res);
    if (!g) return;
    const [rows] = await pool.query(
      'SELECT id, data, created_at, updated_at FROM recluta_registros WHERE guest_id = ? ORDER BY created_at DESC, id DESC',
      [g.id]
    );
    res.json({ cuenta: { username: g.username, mail: g.mail, codigo: g.codigo }, registros: rows.map(toRegistro) });
  } catch (err) {
    console.error('listRegistros:', err);
    res.status(500).json({ message: 'No se pudieron cargar tus registros' });
  }
};

export const getRegistro = async (req, res) => {
  try {
    const g = await currentRecluta(req, res);
    if (!g) return;
    const [rows] = await pool.query(
      'SELECT id, data, created_at, updated_at FROM recluta_registros WHERE id = ? AND guest_id = ?',
      [req.params.id, g.id]
    );
    if (!rows.length) return res.status(404).json({ message: 'Registro no encontrado' });
    res.json(toRegistro(rows[0]));
  } catch (err) {
    console.error('getRegistro:', err);
    res.status(500).json({ message: 'No se pudo cargar el registro' });
  }
};

export const createRegistro = async (req, res) => {
  try {
    const g = await currentRecluta(req, res);
    if (!g) return;
    const { data, errors } = validateRecluta(req.body || {});
    if (Object.keys(errors).length) return res.status(400).json({ message: Object.values(errors)[0], errors });
    const [r] = await pool.query(
      'INSERT INTO recluta_registros (guest_id, data) VALUES (?, ?)', [g.id, JSON.stringify(data)]
    );
    await logCreate(null, 'babysite', `${quien(g)} registró a ${data.nombre_completo} desde Baby Cloud (registro #${r.insertId})`, new Date(), `${r.insertId}`);
    const [rows] = await pool.query('SELECT id, data, created_at, updated_at FROM recluta_registros WHERE id = ?', [r.insertId]);
    res.status(201).json(toRegistro(rows[0]));
  } catch (err) {
    console.error('createRegistro:', err);
    res.status(500).json({ message: 'No se pudo guardar el registro' });
  }
};

export const updateRegistro = async (req, res) => {
  try {
    const g = await currentRecluta(req, res);
    if (!g) return;
    const [exists] = await pool.query('SELECT id FROM recluta_registros WHERE id = ? AND guest_id = ?', [req.params.id, g.id]);
    if (!exists.length) return res.status(404).json({ message: 'Registro no encontrado' });
    const { data, errors } = validateRecluta(req.body || {});
    if (Object.keys(errors).length) return res.status(400).json({ message: Object.values(errors)[0], errors });
    await pool.query('UPDATE recluta_registros SET data = ? WHERE id = ?', [JSON.stringify(data), req.params.id]);
    await logUpdate(null, 'babysite', `${quien(g)} actualizó el registro de ${data.nombre_completo} (registro #${req.params.id})`, new Date(), `${req.params.id}`);
    const [rows] = await pool.query('SELECT id, data, created_at, updated_at FROM recluta_registros WHERE id = ?', [req.params.id]);
    res.json(toRegistro(rows[0]));
  } catch (err) {
    console.error('updateRegistro:', err);
    res.status(500).json({ message: 'No se pudo guardar el registro' });
  }
};