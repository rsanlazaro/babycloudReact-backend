// backend/routes/guestPortal.routes.js — mounted at /api/guest-portal
// For guests with the IP profile (Baby Cloud → Inicio). The controller checks
// the guest session itself (guests don't pass the users-only auth middleware).
import { Router } from 'express';
import { getMe, updateMe, getDocSignature, saveDoc, streamDoc, findParejaByPasaporte } from '../controllers/guestPortal.controller.js';
import { listRegistros, getRegistro, createRegistro, updateRegistro } from '../controllers/reclutaPortal.controller.js';

const router = Router();

router.get('/me', getMe);
// Recluta guests: their registers (Baby Cloud → Inicio → Nuevo registro / Mis registros)
router.get('/recluta/registros', listRegistros);
router.post('/recluta/registros', createRegistro);
router.get('/recluta/registros/:id', getRegistro);
router.put('/recluta/registros/:id', updateRegistro);
router.put('/me', updateMe);
// Linkar pareja: search another IP by passport
router.get('/pareja', findParejaByPasaporte);
// Documentos iniciales (their own Check list → Primer viaje PDFs)
router.get('/doc-signature', getDocSignature);
router.put('/doc', saveDoc);
router.get('/doc-stream', streamDoc);

export default router;