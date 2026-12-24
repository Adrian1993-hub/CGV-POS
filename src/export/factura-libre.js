'use strict';
// Exportador de productos a la plantilla de importacion de Factura Libre.
// Usa la plantilla oficial (assets/plantilla_productos_FL.xlsx) como base:
// conserva sus 3 hojas y solo reemplaza las filas de la hoja "Productos".
// Los valores permitidos se leen de la hoja "Valores Permitidos" de la propia
// plantilla, asi que si Factura Libre la actualiza basta con reemplazar el archivo.

const path = require('path');
const ExcelJS = require('exceljs');

const PLANTILLA = path.join(__dirname, '..', '..', 'assets', 'plantilla_productos_FL.xlsx');
const COLUMNAS = ['sku', 'nombre', 'descripcion', 'categoria', 'esServicio',
  'precio', 'moneda', 'impuesto', 'unidad', 'barcode'];
const OBLIGATORIAS = ['sku', 'nombre', 'categoria', 'esServicio', 'precio', 'moneda', 'impuesto', 'unidad'];
const SECCIONES = {
  '=== CATEGORÍA ===': 'categoria',
  '=== ES SERVICIO ===': 'esServicio',
  '=== MONEDA ===': 'moneda',
  '=== IMPUESTO ===': 'impuesto',
  '=== UNIDAD DE MEDIDA ===': 'unidad',
};

function txt(v) { return v === null || v === undefined ? '' : String(v).trim(); }

// Lee {categoria:[...], esServicio:[...], ...} de la hoja "Valores Permitidos".
function leerPermitidos(ws) {
  const out = {};
  let actual = null;
  ws.eachRow((row) => {
    const a = txt(row.getCell(1).value);
    if (SECCIONES[a]) { actual = SECCIONES[a]; out[actual] = []; return; }
    if (!actual || !a || a === 'Valor') return;
    out[actual].push(a);
  });
  for (const k of Object.values(SECCIONES)) {
    if (!out[k] || !out[k].length) throw new Error(`La plantilla no trae valores permitidos para "${k}"`);
  }
  return out;
}

async function cargarPlantilla(ruta = PLANTILLA) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(ruta);
  const ws = wb.getWorksheet('Productos');
  const vp = wb.getWorksheet('Valores Permitidos');
  if (!ws || !vp) throw new Error('La plantilla debe tener las hojas "Productos" y "Valores Permitidos"');
  return { wb, ws, permitidos: leerPermitidos(vp) };
}

// Precio con punto decimal y 2 decimales, como pide la plantilla ("119.99").
function formatoPrecio(p) {
  const n = typeof p === 'number' ? p : Number(txt(p).replace(',', '.'));
  if (!Number.isFinite(n) || n < 0) return null;
  return n.toFixed(2);
}

// Devuelve { filas, errores }. Cada error: { fila, sku, campo, mensaje }.
// "fila" es el numero de fila dentro de la lista recibida (empieza en 1).
function validar(productos, permitidos) {
  const errores = [];
  const filas = [];
  const vistos = new Set();
  productos.forEach((p, i) => {
    const err = (campo, mensaje) => errores.push({ fila: i + 1, sku: txt(p.sku), campo, mensaje });
    const f = {};
    for (const c of COLUMNAS) f[c] = txt(p[c]);
    for (const c of OBLIGATORIAS) if (!f[c] && c !== 'precio') err(c, 'Campo obligatorio vacio');
    if (f.sku) {
      const k = f.sku.toLowerCase();
      if (vistos.has(k)) err('sku', 'SKU repetido'); else vistos.add(k);
    }
    const precio = formatoPrecio(p.precio);
    if (precio === null) err('precio', 'Precio invalido (use numero con punto decimal)'); else f.precio = precio;
    if (typeof p.esServicio === 'boolean') f.esServicio = p.esServicio ? 'SI' : 'NO';
    for (const campo of ['categoria', 'esServicio', 'moneda', 'impuesto', 'unidad']) {
      if (f[campo] && !permitidos[campo].includes(f[campo])) {
        err(campo, `Valor "${f[campo]}" no permitido (use: ${permitidos[campo].join(', ')})`);
      }
    }
    if (f.barcode && !/^\d{6,20}$/.test(f.barcode)) err('barcode', 'Codigo de barras debe ser solo digitos (6 a 20)');
    filas.push(f);
  });
  return { filas, errores };
}

// Genera el .xlsx. Si hay errores no genera nada: devuelve { ok:false, errores }.
// Con ok:true devuelve { ok:true, buffer, total }.
async function exportarProductos(productos, opciones = {}) {
  const { wb, ws, permitidos } = await cargarPlantilla(opciones.plantilla);
  const { filas, errores } = validar(productos, permitidos);
  if (errores.length) return { ok: false, errores };

  // Borra los ejemplos y la nota "<-- Borre estos ejemplos..." (fila 2 en adelante).
  const ultima = ws.rowCount;
  for (let r = ultima; r >= 2; r--) ws.spliceRows(r, 1);

  filas.forEach((f, i) => {
    const row = ws.getRow(i + 2);
    COLUMNAS.forEach((c, j) => {
      const cell = row.getCell(j + 1);
      cell.numFmt = '@'; // texto, igual que la plantilla (precio y barcode como texto)
      cell.value = f[c] === '' ? null : f[c];
    });
    row.commit();
  });
  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  return { ok: true, buffer, total: filas.length };
}

// De producto del POS a fila de Factura Libre. El precio va sin ITBMS; FL aplica el impuesto.
// OJO: no lleva existencias ni costo porque la plantilla de FL no tiene esas columnas.
// Un negocio que no es contribuyente no cobra ITBMS: todo sale como NOTAX.
function desdePos(p, cobraItbms = true) {
  const cat = p.es_servicio ? 'Servicios' : p.categoria === 'Ferretería' ? 'Hardware' : 'Productos';
  const barras = [...(p.codigos || []).filter((c) => c.factor === 1).map((c) => c.codigo), p.sku].find((c) => /^\d{6,20}$/.test(c)) || '';
  return { sku: p.sku, nombre: p.nombre, descripcion: p.descripcion, categoria: cat, esServicio: !!p.es_servicio, precio: (p.precio_c / 100).toFixed(2),
    moneda: 'USD', impuesto: p.itbms && cobraItbms ? 'ITBMS' + p.itbms : 'NOTAX', unidad: p.unidad, barcode: barras };
}

module.exports = { desdePos, exportarProductos, validar, cargarPlantilla, leerPermitidos, formatoPrecio, COLUMNAS };
