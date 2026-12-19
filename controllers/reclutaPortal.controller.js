// backend/controllers/reclutaPortal.controller.js — mounted at /api/guest-portal/recluta
// Guests with the "Recluta" profile register candidates from Baby Cloud → Inicio:
//   GET  /registros  → their registers (newest first), for the table, each with
//                      its Sort_GESCA status and whether the Beta / Latido
//                      payments were made (Esquema de pagos, linked by CURP)
//   POST /registros  → a new register; it also creates the GESCA's profile in
//                      Sort_GESCA, marked "Formulario GESCA" (origen)
// A Recluta cannot change or delete a register: only an administrator can,
// in Sort_GESCA. Fields are checked with services/reclutaForm.js.
// Saved in recluta_registros (migration steps 19-20).

import pool from '../db.js';
import { validateRecluta } from '../services/reclutaForm.js';
import { insertCandidateFromForm } from '../services/sortGesRecords.js';
import { logCreate } from '../services/activityLogger.js';
import { normalizeCurp } from '../services/curp.js';
import { gescaStatusesFor } from './sortGes.controller.js';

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
const parseJson = (v, fb) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v) ?? fb; } catch { return fb; } };

/**
 * For the "Mis registros" table — only states and dates, never amounts:
 *   status   Status General / Contra Status of the GESCA in Sort_GESCA
 *   beta     Pago beta:   { estado, fecha }
 *   latido   Pago latido: { estado, fecha }
 * Payment states (Esquema de pagos, found by the CURP of the GESCA in Alta Gesca,
 * the same link Sort_GESCA uses):
 *   no_asignado  she has no payment scheme yet
 *   esperando    scheme exists, nothing to pay yet
 *   solicitado   Beta:   the last Transferencia was paid and its Prueba Beta is still unpaid
 *                Latido: a Beta positiva is marked and "8 SDG" (Latido) is still unpaid
 *   realizado    Beta:   the Prueba Beta of the last Transferencia was paid
 *                Latido: "8 SDG" was paid
 *                fecha = the date captured when the payment was marked (Extrato gastos)
 */
const NO_ASIGNADO = { estado: 'no_asignado', fecha: null };

export function pagosDesdeEsquema(transferencias, rowStates, extrato) {
  const all = Array.isArray(transferencias) ? transferencias : [];
  const rs = rowStates && typeof rowStates === 'object' ? rowStates : {};
  const fechaDe = (autoKey) => {
    const e = (Array.isArray(extrato) ? extrato : []).find(x => x && x.autoKey === autoKey);
    return e?.fecha ? String(e.fecha).slice(0, 10) : null;
  };
  // Transferencias shown in the scheme: up to the first one with Beta positiva
  const okIdx = all.findIndex(t => t?.successful);
  const visibles = okIdx === -1 ? all : all.slice(0, okIdx + 1);
  const ultima = [...visibles].reverse().find(t => t?.completed || t?.transCompleted);

  let beta = { estado: 'esperando', fecha: null };
  if (ultima?.completed) beta = { estado: 'realizado', fecha: fechaDe(`transferencia_${ultima.id}`) };
  else if (ultima?.transCompleted) beta = { estado: 'solicitado', fecha: null };

  let latido = { estado: 'esperando', fecha: null };
  if (rs.sdg8?.completed) latido = { estado: 'realizado', fecha: fechaDe('fixed_sdg8') };
  else if (okIdx !== -1) latido = { estado: 'solicitado', fecha: null };

  return { beta, latido };
}

async function seguimiento(rows) {
  const candIds = rows.map(r => r.candidate_id).filter(Boolean);
  if (!candIds.length) return {};
  const [statuses, [altas]] = await Promise.all([
    gescaStatusesFor(candIds),
    pool.query('SELECT candidate_id, curp FROM sort_ges_alta_gesca WHERE candidate_id IN (?)', [candIds]),
  ]);
  const curpBy = {};
  altas.forEach(a => { const c = normalizeCurp(a.curp); if (c) curpBy[a.candidate_id] = c; });
  const curps = [...new Set(Object.values(curpBy))];
  const pagosBy = {};
  if (curps.length) {
    const [pays] = await pool.query(
      'SELECT curp, transferencias, row_states, extrato_gastos FROM payments_gest WHERE curp IN (?)', [curps]
    );
    pays.forEach(p => {
      pagosBy[normalizeCurp(p.curp)] = pagosDesdeEsquema(
        parseJson(p.transferencias, []), parseJson(p.row_states, {}), parseJson(p.extrato_gastos, [])
      );
    });
  }
  const out = {};
  candIds.forEach(id => {
    const pago = pagosBy[curpBy[id]] || null;
    out[id] = { status: statuses[id] || null, beta: pago ? pago.beta : NO_ASIGNADO, latido: pago ? pago.latido : NO_ASIGNADO };
  });
  return out;
}

const quien = (g) => `${g.username} (Recluta${g.codigo ? ` ${g.codigo}` : ''})`;

export const listRegistros = async (req, res) => {
  try {
    const g = await currentRecluta(req, res);
    if (!g) return;
    const [rows] = await pool.query(
      'SELECT id, data, candidate_id, created_at, updated_at FROM recluta_registros WHERE guest_id = ? ORDER BY created_at DESC, id DESC',
      [g.id]
    );
    // Status / payments are extra information: if they fail, the table still loads
    const seg = await seguimiento(rows).catch(err => { console.error('recluta seguimiento:', err); return {}; });
    res.json({
      cuenta: { username: g.username, mail: g.mail, codigo: g.codigo },
      registros: rows.map(r => ({ ...toRegistro(r), seguimiento: seg[r.candidate_id] || null })),
    });
  } catch (err) {
    console.error('listRegistros:', err);
    res.status(500).json({ message: 'No se pudieron cargar tus registros' });
  }
};

export const createRegistro = async (req, res) => {
  let conn;
  try {
    const g = await currentRecluta(req, res);
    if (!g) return;
    const { data, errors } = validateRecluta(req.body || {});
    if (Object.keys(errors).length) return res.status(400).json({ message: Object.values(errors)[0], errors });

    // Register + its Sort_GESCA profile: all or nothing
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const [r] = await conn.query('INSERT INTO recluta_registros (guest_id, data) VALUES (?, ?)', [g.id, JSON.stringify(data)]);
    const candidateId = await insertCandidateFromForm(conn, data, r.insertId);
    await conn.query('UPDATE recluta_registros SET candidate_id = ? WHERE id = ?', [candidateId, r.insertId]);
    await conn.commit();

    await logCreate(
      null, 'babysite',
      `${quien(g)} registró a ${data.nombre_completo} desde Baby Cloud (registro #${r.insertId}); se creó la gestante #${candidateId} en Sort_GESCA (Formulario GESCA)`,
      new Date(), `${candidateId}`
    );
    const [rows] = await pool.query('SELECT id, data, created_at, updated_at FROM recluta_registros WHERE id = ?', [r.insertId]);
    const seg = await seguimiento([{ candidate_id: candidateId }]).catch(() => ({}));
    res.status(201).json({ ...toRegistro(rows[0]), seguimiento: seg[candidateId] || null });
  } catch (err) {
    if (conn) await conn.rollback().catch(() => {});
    console.error('createRegistro:', err);
    res.status(500).json({ message: 'No se pudo guardar el registro' });
  } finally {
    if (conn) conn.release();
  }
};