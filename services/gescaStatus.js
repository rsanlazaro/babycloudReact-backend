// backend/services/gescaStatus.js
// Sort_GESCA → "Status General" and "Contra Status", calculated from the
// gestante's data. A register can be in two stages at the same time (e.g.
// Atn Previa and Seguros): the most advanced one is the Status General and
// the other one the Contra Status. Both always have a value.
//
// Stages (most advanced first):
//   liberada    Listado de seguros → seguro liberado or asignado
//   seguros     sent to Listado de seguros, seguro not liberado yet
//               (enviado · espera póliza · fecha de asignación)
//   atn_previa  at least one Cita Previa (any sub-tab) not completed
//               (Status cita and Status both "Completado" = completed)
//   admision    always: a new profile starts here
//
//   Status General = most advanced active stage (Admisión when none)
//   Contra Status  = second active stage; when there is no other one, how the
//                    admission is going: "Incompleto" (a new profile) or
//                    "Completo" once the 5 admission items are done
//                    (admisionCompleta below); "Posible descarte" when it was
//                    registered (button in the profile)
//
// alta_seguro: result of services/seguroStatus.js → computeAltaSeguro

export const GESCA_STAGES = ['liberada', 'seguros', 'atn_previa', 'admision'];
export const POSIBLE_DESCARTE = 'posible_descarte';

const SEGURO_EN_CURSO = ['enviado', 'espera_poliza', 'fecha_asignacion'];
const SEGURO_LIBERADO = ['liberada', 'asignada'];

// A cita took place when it was confirmed by WhatsApp (status 'confirmado') and
// its date has passed, or it has the old "Completada" (status 'completado').
// Same rule as isCitaAtendida in frontend/src/config/citaPreviaCatalogs.js.
const ymd = (v) => {
  if (!v) return '';
  if (v instanceof Date) {
    return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  }
  return String(v).slice(0, 10);
};
const citaAtendida = (c) => {
  if (c.asistencia === 'asistio') return true;      // "Confirmar" (attendance)
  if (c.asistencia === 'no_asistio') return false;  // "No Asistió"
  if (c.status === 'completado') return true;
  const fecha = ymd(c.fecha_cita);
  return c.status === 'confirmado' && !!fecha && fecha < ymd(new Date());
};
const citaCompleta = (c) => citaAtendida(c) && c.status_resultados === 'completado';

/**
 * Admisión is COMPLETE when the 5 items of the Admisiones table are done
 * (same rules as its columns, frontend SortGesList.js):
 *   1° Consulta  first "Iniciales" cita: Status cita and Status both Completado
 *   Labs         that same cita: Status (resultados) Completado
 *   HIM          Psico Inicial → HIM 1 has a recomendación (not "Sin datos")
 *   Trat previo  first "Tratamiento previo" cita: both statuses Completado
 *   ACO          a date in Tiempo método ACO
 * citas must be in creation order (oldest first) and include sub_tab.
 */
export const admisionCompleta = ({ citas = [], him1 = '', aco = '' } = {}) => {
  const first = (sub) => citas.find(c => c.sub_tab === sub);
  const ini = first('iniciales');
  const trat = first('tratamiento_previo');
  return !!(ini && citaCompleta(ini))
    && !!(ini && ini.status_resultados === 'completado')
    && !!him1 && him1 !== 'sin_datos'
    && !!(trat && citaCompleta(trat))
    && !!aco;
};

/** Was "Posible descarte" registered? (older rows may have it in either column) */
export const hasDescarte = (row = {}) =>
  row.status_general === POSIBLE_DESCARTE || row.contra_status === POSIBLE_DESCARTE;

/**
 * @param {object}  p
 * @param {object}  p.altaSeguro  { key } from computeAltaSeguro
 * @param {Array}   p.citas       Cita Previa rows ({ sub_tab, status, status_resultados }), oldest first
 * @param {boolean} p.descarte    "Posible descarte" registered
 * @param {string}  p.him1        Psico Inicial → HIM 1 recomendación
 * @param {string}  p.aco         Tiempo método ACO (date)
 * @returns {{ status_general: string, contra_status: string }}
 */
export const computeGescaStatus = ({ altaSeguro, citas = [], descarte = false, him1 = '', aco = '' } = {}) => {
  const key = altaSeguro?.key;
  const active = [];
  if (SEGURO_LIBERADO.includes(key)) active.push('liberada');
  if (SEGURO_EN_CURSO.includes(key)) active.push('seguros');
  if (citas.some(c => !citaCompleta(c))) active.push('atn_previa');

  const admisionEstado = admisionCompleta({ citas, him1, aco }) ? 'completo' : 'incompleto';
  const general = active[0] || 'admision';
  const contra = descarte ? POSIBLE_DESCARTE : (active[1] || admisionEstado);
  return { status_general: general, contra_status: contra };
};