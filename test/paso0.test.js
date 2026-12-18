'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ExcelJS = require('exceljs');
const { exportarProductos, validar, cargarPlantilla } = require('../src/export/factura-libre');
const { crearServidor } = require('../src/server');

const base = { sku: 'TOR-001', nombre: 'Tornillo 1/4', descripcion: '', categoria: 'Productos',
  esServicio: false, precio: 0.25, moneda: 'USD', impuesto: 'ITBMS7', unidad: 'und', barcode: '7501234567890' };

async function leer(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  return wb;
}

test('los valores permitidos se leen de la plantilla', async () => {
  const { permitidos } = await cargarPlantilla();
  assert.deepEqual(permitidos.impuesto, ['NOTAX', 'ITBMS7', 'ITBMS10', 'ITBMS15']);
  assert.deepEqual(permitidos.moneda, ['USD', 'PAB']);
  assert.ok(permitidos.unidad.includes('Caja') && permitidos.unidad.includes('m3'));
  assert.equal(permitidos.categoria.length, 6);
});

test('exporta con la misma estructura de la plantilla', async () => {
  const r = await exportarProductos([base, { ...base, sku: 'AGUA-1', nombre: 'Agua 500ml', impuesto: 'NOTAX', precio: '0,75', barcode: '' }]);
  assert.equal(r.ok, true);
  const wb = await leer(r.buffer);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['Instrucciones', 'Productos', 'Valores Permitidos']);
  const ws = wb.getWorksheet('Productos');
  const enc = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((c) => ws.getRow(1).getCell(c).value);
  assert.deepEqual(enc, ['Código (SKU) *', 'Nombre *', 'Descripción', 'Categoría *', 'Es Servicio *',
    'Precio *', 'Moneda *', 'Impuesto *', 'Unidad *', 'Código de Barras']);
  assert.equal(ws.getRow(2).getCell(1).value, 'TOR-001');
  assert.equal(ws.getRow(2).getCell(5).value, 'NO');
  assert.equal(ws.getRow(2).getCell(6).value, '0.25');
  assert.equal(ws.getRow(2).getCell(10).value, '7501234567890');
  assert.equal(ws.getRow(3).getCell(6).value, '0.75');
  assert.equal(ws.getRow(3).getCell(8).value, 'NOTAX');
});

test('no deja ejemplos de la plantilla ni la nota "Borre estos ejemplos"', async () => {
  const r = await exportarProductos([base]);
  const ws = (await leer(r.buffer)).getWorksheet('Productos');
  const textos = [];
  ws.eachRow((row) => row.eachCell((c) => textos.push(String(c.value))));
  assert.ok(!textos.some((t) => /LAPTOP|Borre|SERV-|SOFT-/.test(t)));
  assert.equal(ws.actualRowCount, 2);
});

test('rechaza valores no permitidos, SKU repetido y datos vacios', async () => {
  const malos = [
    { ...base, impuesto: 'ITBMS5' },
    { ...base, sku: 'tor-001' },
    { ...base, sku: 'X', nombre: '' },
    { ...base, sku: 'Y', precio: 'abc' },
    { ...base, sku: 'Z', unidad: 'caja' },
    { ...base, sku: 'W', barcode: '12ab' },
  ];
  const r = await exportarProductos([base, ...malos]);
  assert.equal(r.ok, false);
  const campos = r.errores.map((e) => e.campo + ':' + e.fila);
  for (const esperado of ['impuesto:2', 'sku:3', 'nombre:4', 'precio:5', 'unidad:6', 'barcode:7']) {
    assert.ok(campos.includes(esperado), 'falta error ' + esperado + ' en ' + campos);
  }
});

test('validar acepta esServicio booleano', async () => {
  const { permitidos } = await cargarPlantilla();
  const { filas, errores } = validar([{ ...base, categoria: 'Servicios', esServicio: true, unidad: 'Hora' }], permitidos);
  assert.equal(errores.length, 0);
  assert.equal(filas[0].esServicio, 'SI');
});

test('servidor: guarda producto, recibe foto y exporta', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgv-test-'));
  const s = crearServidor({ dataDir: dir, puerto: 0, host: '127.0.0.1' });
  const puerto = await s.iniciar();
  const u = (p) => `http://127.0.0.1:${puerto}${p}`;
  try {
    let r = await fetch(u('/api/productos'), { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sku: 'CLA-1', nombre: 'Clavo 2in', precio: 1.5, impuesto: 'ITBMS7', unidad: 'lb', categoria: 'Productos' }) });
    assert.equal((await r.json()).ok, true);

    r = await fetch(u('/api/productos'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"sku":"A"}' });
    assert.equal(r.status, 400);

    const foto = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    r = await fetch(u('/api/foto'), { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: foto });
    const j = await r.json();
    assert.equal(j.ok, true);
    assert.ok(fs.existsSync(path.join(dir, 'fotos', j.archivo)));

    r = await fetch(u('/api/foto'), { method: 'POST', headers: { 'Content-Type': 'text/html' }, body: '<x>' });
    assert.equal(r.status, 415);

    r = await fetch(u('/api/export/factura-libre'));
    assert.equal(r.status, 200);
    const ws = (await leer(Buffer.from(await r.arrayBuffer()))).getWorksheet('Productos');
    assert.equal(ws.getRow(2).getCell(1).value, 'CLA-1');
    assert.equal(ws.getRow(2).getCell(9).value, 'lb');

    r = await fetch(u('/../../etc/passwd'));
    assert.equal(r.status, 404);
    r = await fetch(u('/%2e%2e/package.json'));
    assert.equal(r.status, 404);
    for (const pagina of ['/', '/movil']) assert.equal((await fetch(u(pagina))).status, 200);
  } finally {
    await s.detener();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('respaldo consistente y datos persisten al reabrir', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgv-bk-'));
  const { abrir } = require('../src/db');
  let b = abrir(dir);
  b.guardarProducto({ sku: 'P1', nombre: 'Uno', precio: 2 });
  b.respaldar(path.join(dir, 'bk', 'copia.db'));
  assert.throws(() => b.respaldar(path.join(dir, 'bk', 'copia.db')), /ya existe/);
  b.cerrar();
  b = abrir(dir);
  assert.equal(b.listarProductos().length, 1);
  b.cerrar();
  const { DatabaseSync } = require('node:sqlite');
  const c = new DatabaseSync(path.join(dir, 'bk', 'copia.db'));
  assert.equal(c.prepare('SELECT COUNT(*) n FROM productos').get().n, 1);
  c.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
