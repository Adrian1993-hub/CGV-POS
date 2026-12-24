'use strict';
const test = require('node:test'), a = require('node:assert/strict'), path = require('path'), fs = require('fs');
const { nuevo, xml, CUFE } = require('./ayuda'); const { leerXml, cufeDe } = require('../src/facturas/xml'); const { leerPdf, aNum } = require('../src/facturas/pdf');
const T = (nombre, fn) => test(nombre, async () => { const x = nuevo(); try { await fn(x); } finally { x.fin(); } });
const pdf = (f) => fs.readFileSync(path.join(__dirname, 'datos', f)), cod = (c) => (e) => { a.equal(e.codigo, c, e.message); return true; };
const L = [['A-01', 'TORNILLO CAJA 100', 4, 6.5, '01', '7501234567890'], ['C-3', 'ARROZ &amp; MAS', 10, 2.1, '00']];
const listo = (f, extra) => ({ id: f.id, proveedor_id: f.proveedor_id, factura: f.factura, fecha_factura: f.fecha, sub_c: f.sub_c, itbms_c: f.itbms_c, total_c: f.total_c, confirmo: true, lineas: f.lineas.map((l) => ({ ...l, ...(l.sugerido || {}) })), ...extra });

test('XML: en sobre, suelto y con prefijo dan lo mismo', () => {
  for (const o of [{}, { sobre: false }, { prefijo: 'ns2' }]) {
    const f = leerXml(xml(L, o)); a.equal(f.cufe, CUFE); a.equal(f.proveedor.ruc, '155-222-333'); a.equal(f.fecha, '2026-12-09'); a.equal(f.total_c, 4882); a.equal(f.itbms_c, 182);
    a.equal(f.lineas.length, 2); a.deepEqual([f.lineas[0].cantidad, f.lineas[0].costo_bulto, f.lineas[0].itbms, f.lineas[0].gtin], [4, 6.5, 7, '7501234567890']); a.equal(f.lineas[1].descripcion, 'ARROZ & MAS'); a.deepEqual(f.avisos, []);
  }
});
test('XML: rechaza basura, entidades y avisa nota de credito', () => {
  for (const s of ['<a>1</a>', '<rFE><x', '<!DOCTYPE x [<!ENTITY a "b">]><rFE/>']) a.throws(() => leerXml(s));
  a.match(leerXml(xml(L, { iDoc: '04' })).avisos.join(), /NOTA DE CRÉDITO/); a.match(leerXml(xml(L).toString().replace('<dVTot>48.82', '<dVTot>99.82')).avisos.join(), /suman/);
});
test('QR: saca el CUFE del enlace y rechaza un codigo de producto', () => { a.equal(cufeDe(`https://dgi-fep.mef.gob.pa/Consultas/FacturasPorQR?chFE=${CUFE}&iAmb=1&digestValue=x`), CUFE); a.equal(cufeDe('7501234567890'), null); });
test('numeros con coma o punto', () => { a.deepEqual(['1,200.00', '1.200,50', 'B/. 3.25', '$4', 'x', '1,200'].map(aNum), [1200, 1200.5, 3.25, 4, null, 1200]); });
test('PDF digital: tabla, descuento, descripcion en varias lineas, total y CUFE', async () => {
  const f = await leerPdf(pdf('factura_inventada.pdf')); a.equal(f.lineas.length, 4, JSON.stringify(f, null, 1));
  a.deepEqual(f.lineas.map((l) => [l.codigo, l.cantidad, l.importe_c, l.itbms, l.dudosa]), [['A-01', 4, 2600, 7, false], ['B-20', 10, 11250, 7, false], ['C-3', 1200, 252000, 0, false], ['D-9', 2, 2800, 7, false]]);
  a.match(f.lineas[3].descripcion, /MANGUERA.*CONECTORES/); a.equal(f.total_c, 269816); a.equal(f.itbms_c, 1166); a.equal(f.factura, '0000004321'); a.equal(f.fecha, '2026-12-09'); a.equal(f.proveedor.ruc, '155-222-333'); a.match(f.cufe, /^FE0120000155222333/); a.deepEqual(f.avisos, []);
});
test('PDF que no cuadra avisa; escaneado se detecta', async () => { a.match((await leerPdf(pdf('factura_no_cuadra.pdf'))).avisos.join(), /suman/); await a.rejects(leerPdf(pdf('escaneo.pdf')), cod('sin_texto')); });

test('foto: lee la tabla, endereza y quita sombra; lo ilegible no lo inventa', async () => {
  const { leerFoto, apagar } = require('../src/facturas/foto');
  try {
    const f = await leerFoto(pdf('foto_buena.jpg'), 'image/jpeg'); a.deepEqual(f.lineas.map((l) => [l.cantidad, l.importe_c, l.itbms]), [[4, 2600, 7], [10, 11250, 7], [1200, 252000, 0], [2, 2800, 7]]); a.equal(f.total_c, 269816); a.match(f.avisos[0], /Compare cada línea/);
    const e = await leerFoto(pdf('escaneo.pdf'), 'application/pdf'); a.equal(e.lineas.length, 0); a.match(e.avisos[0], /no se pudo leer/);
  } finally { await apagar(); }
});
T('foto en la bandeja: se lee sola, no toca inventario y una imagen rota no tumba nada', async (x) => {
  const b = x.bandeja(); try {
    const r = await b.recibir(x.admin, pdf('foto_buena.jpg')); a.equal(b.listar()[0].leyendo, true); await b.esperar(r.id); const f = b.abrir(r.id); a.equal(f.lineas.length, 4); a.equal(f.cufe, null); a.equal(f.proveedor_id, x.prov.id); a.equal(x.n.entradas().length, 0);
    x.n.crearEntrada(x.admin, { tipo: 'solo_factura', proveedor_id: x.prov.id, factura: '001-4321', sub_c: 100, itbms_c: 0, total_c: 100 }); a.match(b.abrir(r.id).avisos[0], /ya hay una entrada/);
    const m = await b.recibir(x.admin, Buffer.from([0xff, 0xd8, 0xff, 9, 9])); await b.esperar(m.id); a.match(b.abrir(m.id).avisos[0], /No se pudo leer/);
  } finally { await b.cerrar(); }
});
T('flujo completo: recibir no toca inventario, aprobar si, y aprende los nombres', async (x) => {
  const { n, admin, prov, prod } = x, b = x.bandeja(), p = prod({ nombre: 'Tornillo goloso 1/4', codigos: [{ codigo: '7501234567890', factor: 100 }] });
  const r = await b.recibir(admin, xml(L)); let f = b.abrir(r.id); a.equal(f.proveedor_id, prov.id); a.equal(f.lineas[0].sugerido.producto_id, p.id); a.equal(f.lineas[0].sugerido.factor, 100); a.equal(f.lineas[1].sugerido, null); a.equal(n.producto(p.id).stock, 0);
  a.throws(() => b.aprobar(admin, listo(f)), cod('sin_producto'));
  const d = listo(f); d.lineas[1].nuevo = { sku: 'ARROZ5', nombre: 'Arroz 5 lb', precio_c: 300, itbms: 0 }; a.throws(() => b.aprobar(admin, { ...d, confirmo: false }), /confirmación/);
  a.throws(() => b.aprobar(admin, { ...structuredClone(d), total_c: 9999 }), cod('no_cuadra')); a.equal(n.buscarProductos({ q: 'ARROZ5' }).length, 0, 'nada a medias');
  const e = b.aprobar(admin, d); a.equal(e.total_c, 4882); a.equal(n.producto(p.id).stock, 400); a.equal(n.producto(p.id).costo, 0.065); a.equal(n.buscarProductos({ q: 'ARROZ5' })[0].stock, 10); a.equal(n.deudas({ tipo: 'cxp' })[0].saldo_c, 4882);
  a.throws(() => b.aprobar(admin, d), /procesada/); a.equal((await b.recibir(admin, xml(L))).repetida, true); a.equal((await b.recibir(admin, xml(L, { sobre: false }))).entrada_id, e.id);
  const r2 = await b.recibir(admin, xml([['A-01', 'TORNILLO CAJA 100', 1, 7, '01'], ['ZZ', 'ARROZ & MAS', 1, 2, '00']].map((l) => (l[1] = l[1].replace(/&(?!amp)/, '&amp;'), l)), { cufe: CUFE.slice(0, -1) + '9' })); f = b.abrir(r2.id);
  a.ok(f.lineas.every((l) => l.sugerido && l.sugerido.seguro)); a.equal(f.lineas[0].sugerido.factor, 100);
});
T('recepcion: entra lo recibido, se debe lo facturado y queda anotado', async (x) => {
  const { n, admin, prod } = x, b = x.bandeja(), p = prod(), q = prod(), f = b.abrir((await b.recibir(admin, xml(L))).id), d = listo(f);
  Object.assign(d.lineas[0], { producto_id: p.id, factor: 100, recibido: 3 }); Object.assign(d.lineas[1], { producto_id: q.id, factor: 1, recibido: 0 });
  const e = b.aprobar(admin, d); a.equal(n.producto(p.id).stock, 300); a.equal(n.producto(q.id).stock, 0); a.equal(n.deudas({ tipo: 'cxp' })[0].total_c, 4882); a.match(e.notas, /facturado 4, recibido 3/);
  n.anularEntrada(admin, { id: e.id, motivo: 'mal' }); a.equal(b.listar().length, 1, 'vuelve a la bandeja'); a.equal(n.producto(p.id).stock, 0);
});
T('QR primero y XML despues se juntan; foto queda para escribir a mano', async (x) => {
  const b = x.bandeja(), q = b.porQr(x.admin, { codigo: 'https://x?chFE=' + CUFE }); a.equal(b.porQr(x.admin, { codigo: CUFE }).repetida, true);
  const r = await b.recibir(x.admin, xml(L)); a.equal(r.id, q.id); a.equal(r.mejorada, true); a.equal(b.abrir(q.id).lineas.length, 2);
  const f = await b.recibir(x.admin, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2])); await b.esperar(f.id); a.equal(b.abrir(f.id).origen, 'foto'); await a.rejects(b.recibir(x.admin, Buffer.from('MZ ejecutable')), /Solo se aceptan/);
});
