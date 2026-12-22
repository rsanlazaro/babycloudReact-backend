// routes/sortGes.routes.js
import { Router } from 'express';
import {
  getAllCandidates, getCandidate, createCandidate, updateCandidate, deleteCandidate,
  updateCandidateFoto, registerCandidateStatus,
  getAltaGesca, upsertAltaGesca, getBriefing, updateBriefing, verifyAdminPermission,
  getChecklist, upsertChecklist,
  getSeguroVidaList, createSeguroVida, updateSeguroVida, deleteSeguroVida,
  upsertSeguroVidaPago, deleteSeguroVidaPago,
  getSeguroMatList, createSeguroMat, updateSeguroMat, deleteSeguroMat,
  updateCuotaPago, removeCuotaPago,
  getPsicoInicial, updatePsicoInicialRow,
  getSeguimientoList, createSeguimiento, updateSeguimiento, deleteSeguimiento,
  getCitaPreviaList, createCitaPrevia, updateCitaPrevia, deleteCitaPrevia,
  getCitasControl, createCitaControl, updateCitaControl,
  createPaymentScheme,
  getAllSeguros,
  sendSeguroSolicitud,
} from '../controllers/sortGes.controller.js';

const router = Router();

// ── Candidates ───────────────────────────────────────────────
router.get('/',           getAllCandidates);
router.get('/seguros',    getAllSeguros);   // Listado de seguros — must be before '/:id'
router.post('/',          createCandidate);
router.post('/admin-permission', verifyAdminPermission); // admin password for restricted actions (e.g. Preparación 5+)
router.get('/:id',        getCandidate);
router.put('/:id/foto',   updateCandidateFoto);
router.put('/:id/status', registerCandidateStatus);
router.put('/:id',        updateCandidate);
router.delete('/:id',     deleteCandidate);

// ── Tab 1: Alta GESCA ────────────────────────────────────────
router.get('/:candidateId/alta-gesca', getAltaGesca);
router.post('/:candidateId/payment-scheme', createPaymentScheme); // link with Listado de pagos (by CURP)
router.post('/:candidateId/seguro-solicitud', sendSeguroSolicitud); // Admisiones → Listado de seguros
router.put('/:candidateId/alta-gesca', upsertAltaGesca);
router.get('/:candidateId/briefing',   getBriefing);     // Alta Gesca → Briefing (Plática inicial)
router.put('/:candidateId/briefing',   updateBriefing);

// ── Tab 2: Checklist ─────────────────────────────────────────
router.get('/:candidateId/checklist', getChecklist);
router.put('/:candidateId/checklist', upsertChecklist);

// ── Tab 3: Seguro de Vida ────────────────────────────────────
router.get(    '/:candidateId/seguro-vida',              getSeguroVidaList);
router.post(   '/:candidateId/seguro-vida',              createSeguroVida);
router.put(    '/:candidateId/seguro-vida/:id',          updateSeguroVida);
router.delete( '/:candidateId/seguro-vida/:id',          deleteSeguroVida);
router.put(    '/:candidateId/seguro-vida/:id/pago',     upsertSeguroVidaPago);
router.delete( '/:candidateId/seguro-vida/:id/pago',     deleteSeguroVidaPago);

// ── Tab 3: Seguro de Maternidad ──────────────────────────────
router.get(    '/:candidateId/seguro-mat',               getSeguroMatList);
router.post(   '/:candidateId/seguro-mat',               createSeguroMat);
router.put(    '/:candidateId/seguro-mat/:id',           updateSeguroMat);
router.delete( '/:candidateId/seguro-mat/:id',           deleteSeguroMat);
router.put(    '/:candidateId/seguro-mat/:polizaId/cuotas/:cuotaNum',       updateCuotaPago);
router.delete( '/:candidateId/seguro-mat/:polizaId/cuotas/:cuotaNum/pago',  removeCuotaPago);

// ── Tab 4: Psico Social ──────────────────────────────────────
router.get('/:candidateId/psico-inicial',              getPsicoInicial);
router.put('/:candidateId/psico-inicial/:etapaOrden',  updatePsicoInicialRow);
router.get(    '/:candidateId/seguimiento',            getSeguimientoList);
router.post(   '/:candidateId/seguimiento',            createSeguimiento);
router.put(    '/:candidateId/seguimiento/:id',        updateSeguimiento);
router.delete( '/:candidateId/seguimiento/:id',        deleteSeguimiento);

router.get('/:candidateId/cita-previa', getCitaPreviaList);
router.post('/:candidateId/cita-previa', createCitaPrevia);
router.put('/:candidateId/cita-previa/:id', updateCitaPrevia);
router.delete('/:candidateId/cita-previa/:id', deleteCitaPrevia);
// Prepa/Transfer → Citas de control de cada preparación
router.get('/:candidateId/citas-control', getCitasControl);
router.post('/:candidateId/citas-control', createCitaControl);
router.put('/:candidateId/citas-control/:id', updateCitaControl);

export default router;