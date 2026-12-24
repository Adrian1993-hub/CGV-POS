'use strict';
// Reglas de dinero y fechas. Todo monto se guarda en CENTAVOS enteros (campos *_c).
// El costo unitario se guarda en dolares con 4 decimales, porque una caja rara vez divide exacto.

class ErrorNegocio extends Error {
  constructor(mensaje, codigo = 'regla', extra = {}) { super(mensaje); this.codigo = codigo; this.extra = extra; this.status = 400; }
}
const exigir = (cond, msg, codigo, extra) => { if (!cond) throw new ErrorNegocio(msg, codigo, extra); };

const centavos = (dolares) => Math.round(Number((Number(dolares) * 100).toFixed(6)));
const r4 = (n) => Math.round((Number(n) + Number.EPSILON) * 10000) / 10000;
const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;

function enteroC(v, nombre, { min = 0 } = {}) {
  const n = Number(v);
  exigir(v !== '' && v !== null && Number.isSafeInteger(n) && n >= min, `${nombre}: monto inválido`);
  return n;
}
function numero(v, nombre, { min = 0, mayorQue } = {}) {
  const n = Number(v);
  exigir(v !== '' && v !== null && v !== undefined && Number.isFinite(n) && Math.abs(n) < 1e9 && n >= min, `${nombre}: número inválido`);
  if (mayorQue !== undefined) exigir(n > mayorQue, `${nombre}: debe ser mayor que ${mayorQue}`);
  return n;
}
const texto = (v) => (v === null || v === undefined ? '' : String(v).trim());

// Panama es UTC-5 todo el año (no hay horario de verano).
const enPanama = (ms) => new Date(ms - 5 * 3600e3).toISOString();
const fechaPanama = (ms) => enPanama(ms).slice(0, 10);
const horaPanama = (ms) => enPanama(ms).slice(11, 16);
function sumarDias(fecha, dias) {
  const d = new Date(fecha + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + Number(dias));
  return d.toISOString().slice(0, 10);
}
function fechaValida(v, nombre = 'Fecha') {
  const f = texto(v);
  const d = new Date(f + 'T00:00:00Z');
  exigir(/^\d{4}-\d{2}-\d{2}$/.test(f) && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === f, `${nombre} inválida`);
  return f;
}
const norm = (s) => texto(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

module.exports = { ErrorNegocio, exigir, centavos, r3, r4, enteroC, numero, texto, fechaPanama, horaPanama, enPanama, sumarDias, fechaValida, norm };
