// backend/services/reclutaForm.js
// Form of the guests with the "Recluta" profile (Baby Cloud → their Inicio).
// One catalog for the checks; the frontend mirrors it in
// frontend/src/config/reclutaForm.js. Fields marked required: true need a value.

// In numeric order: R1, R3 … R39 (there is no R2 or R13), then Recomendación
export const RECLUTADORES = [
  'R1',
  ...Array.from({ length: 37 }, (_, i) => `R${i + 3}`).filter(r => r !== 'R13'),
  'Recomendación',
];

export const RECLUTA_FIELDS = {
  nombre_completo:        { required: true, type: 'text', max: 150 },
  celular:                { required: true, type: 'phone' },
  edad:                   { required: true, type: 'int', min: 15, max: 60 },
  fecha_nacimiento:       { required: true, type: 'date' },
  peso_kg:                { required: true, type: 'number', min: 30, max: 250 },
  estatura_cm:            { required: true, type: 'number', min: 120, max: 220 },
  hijos:                  { required: true, options: ['1', '2', '3', '4+'] },
  partos:                 { required: true, options: ['Ninguno', '1', '2', '3+'] },
  cesareas:               { required: true, options: ['Ninguno', '1', '2', '3+'] },
  abortos:                { required: true, options: ['Espontáneos', 'Inducidos', 'Ninguno'] },
  complicaciones:         { required: false, type: 'text', max: 1000 },
  tipo_sangre:            { required: false, options: ['O +', 'A +', 'B +', 'AB +', 'A -', 'O -', 'B -', 'AB -', 'Revisar', 'ORH+'] },
  metodo_anticonceptivo:  { required: true, options: ['Píldoras', 'Condón', 'Implante', 'Parche', 'DIU', 'Ninguno', 'OTB Ligada', 'Otro'] },
  disponibilidad_dia:     { required: true, options: ['Martes', 'Jueves'] },
  disponibilidad_horario: { required: true, options: ['11:00', '16:00'] },
  contacto:               { required: true, options: ['Reclutadora', 'Redes sociales', 'Recomendación'] },
  // only with contacto = Reclutadora
  reclutador:             { required: false, options: RECLUTADORES },
  // only with contacto = Recomendación
  recomendado_por:        { required: false, type: 'text', max: 150 },
};

export const RECLUTA_LABELS = {
  nombre_completo: 'Nombre completo', celular: 'Número de celular', edad: 'Edad',
  fecha_nacimiento: 'Fecha de nacimiento', peso_kg: 'Peso (kg)', estatura_cm: 'Estatura (cm)',
  hijos: 'Hijos', partos: 'Partos', cesareas: 'Cesáreas', abortos: 'Abortos',
  complicaciones: 'Complicaciones durante el embarazo', tipo_sangre: 'Tipo de sangre',
  metodo_anticonceptivo: 'Método anticonceptivo', disponibilidad_dia: 'Disponibilidad de día',
  disponibilidad_horario: 'Disponibilidad de horario', contacto: 'Contacto',
  reclutador: 'Reclutador(a)', recomendado_por: '¿Quién te recomendó?',
};

/**
 * Cleans and checks the form → { data, errors }. errors is { field: message }.
 */
export const validateRecluta = (input = {}) => {
  const data = {};
  const errors = {};
  for (const [key, def] of Object.entries(RECLUTA_FIELDS)) {
    let v = input[key];
    v = v === null || v === undefined ? '' : String(v).trim();
    const label = RECLUTA_LABELS[key];
    if (!v) {
      if (def.required) errors[key] = `${label} es obligatorio`;
      data[key] = '';
      continue;
    }
    if (def.options && !def.options.includes(v)) { errors[key] = `${label}: opción no válida`; continue; }
    if (def.type === 'text' && v.length > def.max) { errors[key] = `${label}: máximo ${def.max} caracteres`; continue; }
    if (def.type === 'phone') {
      const digits = v.replace(/\D/g, '');
      if (digits.length < 10 || digits.length > 13) { errors[key] = `${label}: debe tener 10 dígitos`; continue; }
    }
    if (def.type === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v))) { errors[key] = `${label}: fecha no válida`; continue; }
    }
    if (def.type === 'int' || def.type === 'number') {
      const n = Number(v);
      if (!Number.isFinite(n) || (def.type === 'int' && !Number.isInteger(n))) { errors[key] = `${label}: debe ser un número`; continue; }
      if (n < def.min || n > def.max) { errors[key] = `${label}: entre ${def.min} y ${def.max}`; continue; }
    }
    data[key] = v;
  }
  // Dependent fields
  if (data.contacto === 'Reclutadora') {
    if (!data.reclutador && !errors.reclutador) errors.reclutador = `${RECLUTA_LABELS.reclutador} es obligatorio`;
  } else data.reclutador = '';
  if (data.contacto === 'Recomendación') {
    if (!data.recomendado_por && !errors.recomendado_por) errors.recomendado_por = `${RECLUTA_LABELS.recomendado_por} es obligatorio`;
  } else data.recomendado_por = '';
  return { data, errors };
};