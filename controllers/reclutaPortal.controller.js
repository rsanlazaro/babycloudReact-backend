// backend/controllers/reclutaPortal.controller.js — mounted at /api/guest-portal/recluta
// Self-service form for guests with the "Recluta" profile (Baby Cloud → Inicio):
//   GET  /api/guest-portal/recluta  → their saved form (prefilled from the account)
//   PUT  /api/guest-portal/recluta  → save it (checked with services/reclutaForm.js)
// Saved in guest_recluta_form (one row per guest, data as JSON; migration step 17).

import pool from '../db.js';
import { validateRecluta } from '../services/reclutaForm.js';
import { logUpdate } from '../services/activityLogger.js';

/** The logged-in guest's row, only if it is an enabled Recluta profile */
const currentRecluta = async (req, res) => {
  const sessionGuest = req.session?.guest;
  if (!sessionGuest) { res.status(401).json({ message: 'Unauthorized' }); return null; }
  const [rows] = await pool.query(
    'SELECT id, username, mail, phone, profile, enabled, codigo FROM guests WHERE id = ?', [sessionGuest.id]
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

export const getRecluta = async (req, res) => {
  try {
    const g = await currentRecluta(req, res);
    if (!g) return;
    const [rows] = await pool.query('SELECT data, updated_at FROM guest_recluta_form WHERE guest_id = ?', [g.id]);
    const saved = parse(rows[0]?.data);
    res.json({
      cuenta: { username: g.username, mail: g.mail, codigo: g.codigo },
      // first time: name and phone come from the account
      data: rows.length ? saved : { nombre_completo: g.username || '', celular: g.phone || '' },
      saved: rows.length > 0,
      updated_at: rows[0]?.updated_at || null,
    });
  } catch (err) {
    console.error('getRecluta:', err);
    res.status(500).json({ message: 'No se pudo cargar el formulario' });
  }
};

export const saveRecluta = async (req, res) => {
  try {
    const g = await currentRecluta(req, res);
    if (!g) return;
    const { data, errors } = validateRecluta(req.body || {});
    if (Object.keys(errors).length) {
      return res.status(400).json({ message: Object.values(errors)[0], errors });
    }
    await pool.query(
      `INSERT INTO guest_recluta_form (guest_id, data) VALUES (?, ?)
       ON DUPLICATE KEY UPDATE data = VALUES(data), updated_at = CURRENT_TIMESTAMP`,
      [g.id, JSON.stringify(data)]
    );
    await logUpdate(null, 'babysite', `${g.username} (Recluta${g.codigo ? ` ${g.codigo}` : ''}) llenó su formulario desde Baby Cloud`, new Date(), `${g.id}`);
    res.json({ success: true, data });
  } catch (err) {
    console.error('saveRecluta:', err);
    res.status(500).json({ message: 'No se pudo guardar el formulario' });
  }
};
