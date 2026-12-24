'use strict';
// Lee PDF digitales (con texto). Reconstruye la tabla por la posicion de cada palabra y
// solo da por buena una linea si cantidad x precio cuadra. Un PDF escaneado no tiene texto.
const { exigir, centavos, r4, norm, texto } = require('../core/util');

const aNum = (s) => {
  let t = texto(s).replace(/^(B\/\.?|\$|USD|PAB)\s*/i, ''); if (!/^-?\d[\d.,]*$/.test(t)) return null;
  if (/,\d{1,2}$/.test(t)) t = t.replace(/\./g, '').replace(',', '.'); else t = t.replace(/,/g, '');
  const n = Number(t); return Number.isFinite(n) ? n : null;
};
const COLS = [['descripcion', /^DESCRIP|^PRODUCTO|^ARTICULO|^DETALLE/], ['codigo', /^COD|^SKU|^REF/], ['cantidad', /^CANT/], ['unidad', /^UND|^UNID|^U M$|^UM$/], ['descuento', /^DESC$|^DESCUENTO|^DCTO/],
  ['precio', /^PRECIO|^P UNIT|^VALOR UNIT|^COSTO/], ['itbms', /^ITBMS|^IMPUESTO|^IMP$/], ['importe', /^MONTO|^IMPORTE|^SUBTOTAL|^VALOR ITEM/], ['total', /^TOTAL/]];

async function renglones(buffer) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const tarea = pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: false, verbosity: 0 });
  let doc; try { doc = await tarea.promise; } catch { exigir(false, 'No se pudo abrir el PDF (dañado o con contraseña)'); }
  const out = [];
  try {
    for (let n = 1; n <= Math.min(doc.numPages, 15); n++) {
      const items = (await (await doc.getPage(n)).getTextContent()).items.filter((i) => texto(i.str)).map((i) => ({ t: texto(i.str), x: i.transform[4], y: i.transform[5], w: i.width, h: Math.abs(i.transform[3]) || 8 }));
      items.sort((a, b) => b.y - a.y || a.x - b.x);
      let fila = null;
      for (const i of items) { if (!fila || Math.abs(fila.y - i.y) > Math.max(2, i.h * 0.45)) { fila = { y: i.y, c: [] }; out.push(fila); } fila.c.push(i); }
    }
  } finally { await tarea.destroy(); }
  // Une palabras pegadas (un mismo campo) y separa las que tienen hueco de columna.
  for (const f of out) {
    f.c.sort((a, b) => a.x - b.x); const u = [];
    for (const i of f.c) { const p = u[u.length - 1]; if (p && i.x - (p.x + p.w) < i.h * 0.6) { p.t += (i.x - (p.x + p.w) > i.h * 0.12 ? ' ' : '') + i.t; p.w = i.x + i.w - p.x; } else u.push({ ...i }); }
    f.c = u; f.t = u.map((i) => i.t).join(' ');
  }
  return out;
}

function encabezado(f) {
  const cols = {};
  // Las columnas que no interesan ("No.") tambien se guardan, para que su contenido no se pegue a la vecina.
  f.c.forEach((i, x) => { const k = norm(i.t), c = COLS.find(([n, re]) => !cols[n] && re.test(k)); cols[c ? c[0] : '_' + x] = { a: i.x, b: i.x + i.w }; });
  return cols.descripcion && cols.cantidad && (cols.precio || cols.importe || cols.total) ? cols : null;
}

async function leerPdf(buffer) {
  const fs = await renglones(buffer), avisos = [];
  exigir(fs.length > 3, 'Este PDF es una imagen escaneada, sin texto', 'sin_texto');
  const todo = fs.map((f) => f.t).join('\n');
  const lineas = []; let cols = null;
  for (const f of fs) {
    const h = encabezado(f); if (h) { cols = h; continue; }
    if (!cols) continue;
    if (/^(SUB ?TOTAL|TOTAL|DESGLOSE|FORMA DE PAGO|VALOR TOTAL|MONTO EXENTO|MONTO GRAVADO)/.test(norm(f.t))) { if (lineas.length) cols = null; continue; }
    const v = {};
    for (const i of f.c) {
      // Cada texto va a la columna cuyo encabezado le queda mas cerca.
      let mejor = null, d = Infinity;
      for (const [n, c] of Object.entries(cols)) { const dd = Math.min(Math.abs(i.x - c.a), Math.abs(i.x + i.w - c.b), Math.abs(i.x + i.w / 2 - (c.a + c.b) / 2)); if (dd < d) { d = dd; mejor = n; } }
      v[mejor] = v[mejor] ? v[mejor] + ' ' + i.t : i.t;
    }
    const cant = aNum(v.cantidad), precio = aNum(v.precio), imp = aNum(v.importe), tot = aNum(v.total), desc = aNum(v.descuento) || 0, tax = aNum(v.itbms);
    if (cant === null || (precio === null && imp === null && tot === null)) {
      // Renglon sin numeros: es la segunda linea de una descripcion larga.
      if (lineas.length && v.descripcion && Object.keys(v).length === 1) lineas[lineas.length - 1].descripcion += ' ' + v.descripcion;
      continue;
    }
    const neto = imp !== null ? imp : precio !== null ? cant * precio - desc : tot - (tax || 0);
    const cuadra = precio === null || [cant * precio, cant * (precio - desc), cant * precio - desc].some((x) => Math.abs(x - neto) <= Math.max(0.02, neto * 0.002));
    let itbms = null; const val = tax !== null ? tax : (tot !== null && imp !== null ? tot - imp : null);
    if (val !== null && neto > 0) { itbms = [0, 7, 10, 15].find((t) => Math.abs(neto * t / 100 - val) <= Math.max(0.02, neto * 0.004)); if (itbms === undefined) itbms = [7, 10, 15].includes(val) ? val : null; }
    lineas.push({ codigo: texto(v.codigo), gtin: '', descripcion: texto(v.descripcion), unidad: texto(v.unidad), cantidad: cant, costo_bulto: cant ? r4(neto / cant) : 0, importe_c: centavos(neto), itbms, itbms_c: itbms === null ? 0 : Math.round(centavos(neto) * itbms / 100), dudosa: !cuadra || itbms === null || !texto(v.descripcion) });
  }
  const monto = (re) => { let r = null; for (const f of fs) if (re.test(norm(f.t))) { const ns = f.c.map((i) => aNum(i.t.split(/\s+/).pop())).filter((n) => n !== null); if (ns.length) r = ns[ns.length - 1]; } return r; };
  const total = monto(/^(TOTAL A PAGAR|TOTAL FACTURA|VALOR TOTAL|TOTAL GENERAL|TOTAL)( |$)/), itb = monto(/^(TOTAL ITBMS|ITBMS|TOTAL IMPUESTO)( |$)/);
  const suma = lineas.reduce((a, l) => a + l.importe_c + l.itbms_c, 0);
  if (!lineas.length) avisos.push('No se reconoció la tabla de productos. Escriba las líneas viendo el PDF.');
  if (total === null) avisos.push('No se encontró el total de la factura.');
  else if (Math.abs(suma - centavos(total)) > Math.max(2, lineas.length)) avisos.push(`Las líneas leídas suman $${(suma / 100).toFixed(2)} y la factura dice $${total.toFixed(2)}. Revise línea por línea.`);
  if (lineas.some((l) => l.dudosa)) avisos.push('Hay líneas marcadas en amarillo que no cuadran o no traen el impuesto claro.');
  const cufe = /FE\d{2}[0-9A-Z-]{40,80}/i.exec(todo.replace(/\s+/g, (m) => (m.includes('\n') ? '' : ' ')));
  const fec = /(\d{4})-(\d{2})-(\d{2})/.exec(todo) || (() => { const m = /(\d{2})[/-](\d{2})[/-](\d{4})/.exec(todo); return m && Number(m[2]) <= 12 ? [0, m[3], m[2], m[1]] : null; })();
  const ruc = /R\.?U\.?C\.?[^0-9A-Z]{0,25}([0-9A-Z]+(?:-[0-9A-Z]+){1,4})/i.exec(todo), nro = /(?:N[uú]mero|N[°ºo]\.?|Factura)\s*(?:de factura)?\s*[:#]?\s*(\d{3,12})\b/i.exec(todo);
  const total_c = total === null ? suma : centavos(total), itbms_c = itb === null ? lineas.reduce((a, l) => a + l.itbms_c, 0) : centavos(itb);
  return { metodo: 'pdf', cufe: cufe ? cufe[0].toUpperCase() : null, proveedor: { nombre: '', ruc: ruc ? ruc[1] : '' }, factura: nro ? nro[1] : '', fecha: fec ? `${fec[1]}-${fec[2]}-${fec[3]}` : '', sub_c: total_c - itbms_c, itbms_c, total_c, lineas, avisos };
}
module.exports = { leerPdf, aNum };
