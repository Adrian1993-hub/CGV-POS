'use strict';
const test = require('node:test'), a = require('node:assert/strict'), http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), ExcelJS = require('exceljs');
const { nuevo, xml } = require('./ayuda'); const { crearServidor } = require('../src/server'); const { exportarAdministrativo, HOJAS } = require('../src/export/administrativo'); const { exportarProductos, desdePos, cargarPlantilla } = require('../src/export/factura-libre');
const abrir = async (b) => { const w = new ExcelJS.Workbook(); await w.xlsx.load(b); return w; };

test('Excel Administrativo: columnas, fechas reales y sin contar doble', async () => {
  const x = nuevo(), { n, admin, prod, prov, reloj } = x;
  try {
    const p = prod({ stock_inicial: 50, costo: 4 }), q = prod({ itbms: 0, stock_inicial: 50 }), c = n.abrirCaja(admin, { inicial_c: 0 });
    n.vender(admin, { items: [{ producto_id: p.id, cantidad: 2 }, { producto_id: q.id, cantidad: 1 }], metodo: 'mixto', pagos: { yappy: 1000, efectivo: 2500 } }); const v = n.vender(admin, { items: [{ producto_id: q.id, cantidad: 1 }], metodo: 'efectivo' });
    n.crearEntrada(admin, { proveedor_id: prov.id, factura: '7', items: [{ producto_id: p.id, bultos: 1, costo_bulto: 4 }] }); n.ajustar(admin, { producto_id: p.id, tipo: 'Merma', nueva: 40, motivo: 'x' });
    n.cerrarCaja(admin, { id: c.id, contado_c: 3140 }); reloj.t += 864e5; n.abrirCaja(admin, { inicial_c: 5000 }); n.anularVenta(admin, { id: v.id, motivo: 'x' });
    const r = await exportarAdministrativo(n), w = await abrir(r.buffer), ws = w.getWorksheet('VENTAS_RAW'); a.deepEqual(w.worksheets.map((s) => s.name), Object.keys(HOJAS));
    const f = ws.getRow(2); a.ok(f.getCell(1).value instanceof Date); a.equal(f.getCell(1).numFmt, 'mmm d, yyyy'); a.equal(f.getCell(13).value, 21.4); a.equal(f.getCell(15).value, 25); a.equal(ws.getRow(3).getCell(15).value, null); a.equal(f.getCell(20).value, 8); a.equal(r.filas.VENTAS_RAW, 2);
    a.equal(r.filas.SALIDAS_RAW, 0, 'la devolucion de una venta ya excluida no se resta otra vez'); a.equal(w.getWorksheet('AJUSTES_RAW').getRow(2).getCell(10).value, -36); a.equal(w.getWorksheet('CIERRES_RAW').getRow(2).getCell(11).value, 0);
  } finally { x.fin(); }
});
test('Factura Libre: 10 columnas, valores permitidos y sin ejemplos', async () => {
  const x = nuevo();
  try {
    const ps = [x.prod({ sku: 'M1', categoria: 'Ferretería', codigos: [{ codigo: '7501234567890' }, { codigo: '999999999', factor: 12 }] }), x.prod({ sku: 'A', itbms: 0, unidad: 'lb', precio_c: 75 }), x.prod({ sku: 'S', es_servicio: 1, unidad: 'Hora' })].map((p) => desdePos(p, true));
    const r = await exportarProductos(ps); a.equal(r.ok, true, JSON.stringify(r.errores)); const w = await abrir(r.buffer), ws = w.getWorksheet('Productos'), fila = (i) => ws.getRow(i).values.slice(1);
    a.deepEqual(w.worksheets.map((s) => s.name), ['Instrucciones', 'Productos', 'Valores Permitidos']); a.equal(ws.actualRowCount, 4); const o = (await cargarPlantilla()).ws; a.deepEqual(fila(1), o.getRow(1).values.slice(1));
    a.deepEqual(fila(2).filter((v) => v != null), ['M1', 'Producto', 'Hardware', 'NO', '10.00', 'USD', 'ITBMS7', 'und', '7501234567890']); a.equal(ws.getRow(3).getCell(8).value, 'NOTAX'); a.equal(ws.getRow(4).getCell(5).value, 'SI');
    a.equal(desdePos(x.n.buscarProductos({ q: 'M1' })[0], false).impuesto, 'NOTAX'); const m = await exportarProductos([ps[0], ps[0], { ...ps[1], unidad: 'saco' }]); a.equal(m.ok, false); a.deepEqual(m.errores.map((e) => e.campo), ['sku', 'unidad']);
  } finally { x.fin(); }
});
test('servidor: sesion, permisos, subida, descargas y puertas cerradas', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgv-s-')), s = crearServidor({ dataDir: dir, puerto: 0, host: '127.0.0.1' }), pto = await s.iniciar(), u = `http://127.0.0.1:${pto}`;
  const api = async (q, d = {}, t) => { const r = await fetch(`${u}/api/${q}`, { method: 'POST', headers: t ? { 'x-sesion': t } : {}, body: JSON.stringify(d) }); return { st: r.status, ...(await r.json().then((j) => (Array.isArray(j) || j === null ? { j } : j))) }; };
  try {
    a.equal((await api('estado')).inicio, true); a.equal((await api('productos')).st, 401); const { token } = await api('iniciar', { nombre: 'Adrian', pin: '4829' }); a.ok(token); a.equal((await api('iniciar', { nombre: 'Otro', pin: '4829' })).st, 400);
    const e = await api('crearUsuario', { nombre: 'Edith', pin: '7391', rol: 'cajero' }, token), t2 = (await api('entrar', { id: e.id, pin: '7391' })).token; a.equal((await api('productos', {}, t2)).codigo, 'cambiar_pin'); await api('cambiarPin', { actual: '7391', nuevo: '8264' }, t2);
    a.equal((await api('productos', {}, t2)).st, 200); for (const q of ['respaldos', 'auditoria', 'config', 'respaldar']) a.equal((await api(q, {}, t2)).codigo, 'permiso', q); a.equal((await fetch(u + '/bajar/administrativo', { headers: { 'x-sesion': t2 } })).status, 400);
    a.equal((await api('guardarProducto', { sku: 'A', nombre: 'Agua', precio_c: 100, itbms: 0 }, t2)).st, 200); a.equal((await api('guardarProducto', { sku: 'A2', nombre: 'x', precio_c: 1.5, itbms: 0 }, t2)).st, 400);
    a.equal((await fetch(u + '/subir/factura', { method: 'POST', body: xml([['a', 'b', 1, 1, '00']]) })).status, 401); const sub = await (await fetch(u + '/subir/factura', { method: 'POST', headers: { 'x-sesion': t2 }, body: xml([['a', 'b', 1, 1, '00']]) })).json(); a.equal(sub.origen, 'xml');
    a.equal((await fetch(`${u}/archivo/${sub.id}`)).status, 401); const ar = await fetch(`${u}/archivo/${sub.id}`, { headers: { 'x-sesion': t2 } }); a.match(ar.headers.get('content-type'), /text\/plain/);
    a.equal((await fetch(u + '/bajar/factura-libre', { headers: { 'x-sesion': t2 } })).status, 200); a.equal((await fetch(u + '/bajar/administrativo', { headers: { 'x-sesion': token } })).status, 200); a.equal((await fetch(u + '/subir/excel', { method: 'POST', headers: { 'x-sesion': token }, body: 'no' })).status, 400);
    for (const p of ['/%2e%2e/package.json', '/..%2fpackage.json', '/api/constructor', '/bajar/toString']) a.notEqual((await fetch(u + p, { headers: { 'x-sesion': token } })).status, 200, p);
    const host = await new Promise((ok) => http.get({ port: pto, host: '127.0.0.1', path: '/', headers: { Host: 'malo.com' } }, (r) => { r.resume(); ok(r.statusCode); })); a.equal(host, 400);
    a.equal((await api('restaurar', { archivo: '../cgv.db' }, token)).st, 400); const bk = await api('respaldar', {}, token); await api('guardarProducto', { sku: 'B', nombre: 'B', precio_c: 1, itbms: 0 }, token);
    a.equal((await api('restaurar', { archivo: bk.archivo }, token)).codigo, 'datos_mas_nuevos'); a.equal((await api('restaurar', { archivo: bk.archivo, acepto_perder: true }, token)).st, 200); a.equal((await api('productos', {}, token)).st, 401);
    a.equal((await api('productos', {}, (await api('entrar', { id: 1, pin: '4829' })).token)).j.length, 1);
  } finally { await s.detener(); fs.rmSync(dir, { recursive: true, force: true }); }
});
