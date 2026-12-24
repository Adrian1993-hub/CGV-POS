'use strict';
const test = require('node:test'), a = require('node:assert/strict'), path = require('path'), fs = require('fs');
const { nuevo, DIA } = require('./ayuda');
const T = (nombre, fn) => test(nombre, async () => { const x = nuevo(); try { await fn(x); } finally { x.fin(); } });
const cod = (c) => (e) => { a.equal(e.codigo, c, e.message); return true; };

T('v10 #1: el respaldo trae TODO, ajustes incluidos', ({ n, admin, prod, dir }) => {
  const p = prod({ stock_inicial: 10 }); n.ajustar(admin, { producto_id: p.id, tipo: 'Merma', nueva: 8, motivo: 'roto' });
  const r = n.b.respaldar(); a.equal(n.b.verificar(r.ruta).conteo.ajustes, 1);
  n.b.restaurar(r.ruta); a.equal(n.ajustes().length, 1); a.equal(n.producto(p.id).stock, 8);
});
T('v10 #2: restaurar no pisa datos nuevos sin aceptar, y guarda copia previa', ({ n, admin, prod }) => {
  const p = prod({ stock_inicial: 100 }), r = n.b.respaldar(); n.abrirCaja(admin, { inicial_c: 0 }); n.vender(admin, { items: [{ producto_id: p.id, cantidad: 5 }], metodo: 'yappy' });
  a.throws(() => n.b.restaurar(r.ruta), cod('datos_mas_nuevos')); a.equal(n.producto(p.id).stock, 95);
  const c = n.b.compararRespaldo(r.ruta); a.equal(c.perderia.ventas, 1);
  const x = n.b.restaurar(r.ruta, { aceptoPerder: true }); a.equal(n.producto(p.id).stock, 100);
  n.b.restaurar(path.join(n.b.dir, 'respaldos', x.previo), { aceptoPerder: true }); a.equal(n.producto(p.id).stock, 95);
});
T('un archivo cualquiera no se puede restaurar', ({ n, dir }) => { const f = path.join(dir, 'x.db'); fs.writeFileSync(f, 'hola'); a.throws(() => n.b.restaurar(f, { aceptoPerder: true })); a.equal(n.usuarios().length, 1); });
T('v10 #3: anular entrada devuelve stock y costo', ({ n, admin, prod, prov }) => {
  const p = prod({ stock_inicial: 10, costo: 9 });
  const e = n.crearEntrada(admin, { proveedor_id: prov.id, factura: 'A1', items: [{ producto_id: p.id, bultos: 5, costo_bulto: 11 }] });
  a.equal(n.producto(p.id).costo, 9.6667); a.equal(n.deudas({ tipo: 'cxp' }).length, 1);
  n.anularEntrada(admin, { id: e.id, motivo: 'error' }); const q = n.producto(p.id); a.equal(q.stock, 10); a.equal(q.costo, 9); a.equal(n.deudas({ tipo: 'cxp' }).length, 0);
});
T('anular una entrada vieja, con venta y otra entrada despues, da el costo como si nunca existio', ({ n, admin, prod, prov }) => {
  const ent = (p, f, c, k) => n.crearEntrada(admin, { proveedor_id: prov.id, factura: f, items: [{ producto_id: p.id, bultos: c, costo_bulto: k }] });
  n.abrirCaja(admin, { inicial_c: 0 }); const v = (p) => n.vender(admin, { items: [{ producto_id: p.id, cantidad: 4 }], metodo: 'yappy' });
  const p = prod({ stock_inicial: 10, costo: 2 }), q = prod({ stock_inicial: 10, costo: 2 });
  const mala = ent(p, 'X', 10, 50); v(p); ent(p, 'Y', 6, 3); v(q); ent(q, 'Z', 6, 3); n.anularEntrada(admin, { id: mala.id, motivo: 'x' });
  a.equal(n.producto(p.id).costo, n.producto(q.id).costo); a.equal(n.producto(p.id).stock, 12);
});
T('v10 #4: la confirmacion muestra lineas y total reales, tambien en solo factura', ({ n, prod }) => {
  const p = prod(); const v = n.previsualizarEntrada({ items: [{ producto_id: p.id, bultos: 2, factor: 12, costo_bulto: 24 }] });
  a.equal(v.num_items, 1); a.equal(v.unidades, 24); a.equal(v.total_c, 5136); a.equal(v.items[0].costo_unit, 2);
  a.equal(n.previsualizarEntrada({ tipo: 'solo_factura', sub_c: 5000, itbms_c: 350, total_c: 5350 }).total_c, 5350);
});
T('v10 #5: busca por codigo de barras, SKU y codigo de caja', ({ n, prod }) => {
  const p = prod({ sku: 'MART', nombre: 'Martillo uña', codigos: [{ codigo: '750000000001' }, { codigo: '750000000099', factor: 12 }] });
  a.equal(n.porCodigo('750000000001').id, p.id); a.equal(n.porCodigo('750000000099').factor, 12); a.equal(n.porCodigo('mart').id, p.id); a.equal(n.porCodigo('nada'), null);
  for (const q of ['750000000001', 'una', 'MARTILLO', 'mart']) a.equal(n.buscarProductos({ q }).length, 1, q);
  a.throws(() => prod({ codigos: [{ codigo: '750000000001' }] }), /ya es de/); a.throws(() => prod({ sku: '750000000001' }), /código de barras/); a.equal(n.buscarProductos().length, 1);
});
T('v10 #8: caja olvidada queda sin contar, no con descuadre cero', ({ n, admin, prod, reloj }) => {
  const p = prod({ stock_inicial: 5 }); n.abrirCaja(admin, { inicial_c: 2000 }); n.vender(admin, { items: [{ producto_id: p.id, cantidad: 1 }], metodo: 'efectivo' }); reloj.t += DIA;
  a.throws(() => n.vender(admin, { items: [{ producto_id: p.id, cantidad: 1 }], metodo: 'efectivo' }), cod('caja_cerrada'));
  const c = n.cajas()[0]; a.equal(c.estado, 'sin_contar'); a.equal(c.contado_c, null); a.equal(c.descuadre_c, null); a.equal(c.esperado_c, 3070);
  n.abrirCaja(admin, { inicial_c: 1000 }); a.equal(n.cerrarCaja(admin, { id: c.id, contado_c: 3000 }).descuadre_c, -70); a.equal(n.cajaActual().inicial_c, 1000);
});
T('v10 #9: sin PIN de fabrica, cifrado, con bloqueo y cambio obligatorio', ({ n, admin, reloj, dir }) => {
  for (const pin of ['1234', '0000', '12', 'abcd', '987654']) a.throws(() => n.crearUsuario(admin, { nombre: 'E', pin, rol: 'cajero' }));
  const e = n.crearUsuario(admin, { nombre: 'Edith', pin: '7391', rol: 'cajero' }); a.equal(e.debe_cambiar, 1);
  a.ok(!JSON.stringify(n.b.todos('SELECT * FROM usuarios')).includes('7391'));
  for (let i = 0; i < 5; i++) a.throws(() => n.entrar({ id: e.id, pin: '5555' }), cod('pin'));
  a.throws(() => n.entrar({ id: e.id, pin: '7391' }), cod('bloqueado')); reloj.t += 6 * 60000; a.equal(n.entrar({ id: e.id, pin: '7391' }).id, e.id);
  a.equal(n.cambiarPin(e, { actual: '7391', nuevo: '8264' }).debe_cambiar, 0);
  a.throws(() => n.ajustar(e, {}), cod('permiso')); a.throws(() => n.editarUsuario(admin, { id: admin.id, activo: false }), /al menos un admin/); a.equal(n.usuario(admin.id).activo, 1);
});
T('venta: ITBMS, vuelto, mixto y suma de pagos', ({ n, admin, prod }) => {
  const p = prod({ precio_c: 333, stock_inicial: 50 }), x = prod({ precio_c: 100, itbms: 0, stock_inicial: 50 }); n.abrirCaja(admin, { inicial_c: 5000 });
  const v = n.vender(admin, { items: [{ producto_id: p.id, cantidad: 3 }, { producto_id: x.id, cantidad: 1 }], metodo: 'efectivo', recibido_c: 2000 });
  a.equal(v.sub_c, 1099); a.equal(v.itbms_c, 70); a.equal(v.total_c, 1169); a.equal(v.cambio_c, 831); a.equal(n.producto(p.id).stock, 47);
  const m = n.vender(admin, { items: [{ producto_id: x.id, cantidad: 10 }], metodo: 'mixto', pagos: { yappy: 600, efectivo: 500 } }); a.equal(m.cambio_c, 100);
  a.throws(() => n.vender(admin, { items: [{ producto_id: x.id, cantidad: 10 }], metodo: 'mixto', pagos: { yappy: 1100 } }), /digitales/);
  a.throws(() => n.vender(admin, { items: [{ producto_id: x.id, cantidad: 10 }], metodo: 'mixto', pagos: { yappy: 100, efectivo: 100 } }), /Falta/);
  a.throws(() => n.vender(admin, { items: [{ producto_id: x.id, cantidad: 10 }], metodo: 'efectivo', recibido_c: 5 }), /menor/);
  const r = n.cajaActual().resumen; a.equal(r.esperado_c, 5000 + 1169 + 400); a.equal(r.ventas.yappy, 600); a.equal(r.num_ventas, 2);
});
T('peso, precio variable, oferta y cantidades invalidas', ({ n, admin, prod }) => {
  n.abrirCaja(admin, { inicial_c: 0 });
  const w = prod({ tipo_venta: 'peso', unidad: 'lb', precio_c: 125, itbms: 0, stock_inicial: 100 }), v = prod({ tipo_venta: 'variable', itbms: 0, stock_inicial: 9 }), o = prod({ oferta_activa: 1, precio_oferta_c: 800, itbms: 0 }), u = prod();
  a.equal(n.cotizar([{ producto_id: w.id, cantidad: 2.345 }]).total_c, 293); a.equal(n.cotizar([{ producto_id: v.id, cantidad: 1, precio_c: 450 }]).total_c, 450); a.equal(n.cotizar([{ producto_id: o.id, cantidad: 1 }]).total_c, 800);
  a.equal(n.cotizar([{ producto_id: u.id, cantidad: 1, precio_c: 1 }]).sub_c, 1000, 'no se puede bajar el precio desde la pantalla');
  for (const c of [0, -1, 1.5, 'x', NaN, '']) a.throws(() => n.cotizar([{ producto_id: u.id, cantidad: c }]), undefined, String(c));
});
T('sobreventa avisa; doble clic no cobra dos veces; un fallo no deja nada a medias', ({ n, admin, prod }) => {
  const p = prod({ stock_inicial: 1 }); n.abrirCaja(admin, { inicial_c: 0 });
  a.throws(() => n.vender(admin, { items: [{ producto_id: p.id, cantidad: 1 }, { producto_id: p.id, cantidad: 1 }], metodo: 'efectivo' }), cod('sin_stock'));
  n.vender(admin, { items: [{ producto_id: p.id, cantidad: 3 }], metodo: 'efectivo', acepta_negativo: true, clave: 'k1' }); n.vender(admin, { items: [{ producto_id: p.id, cantidad: 3 }], metodo: 'efectivo', acepta_negativo: true, clave: 'k1' });
  a.equal(n.ventas().length, 1); a.equal(n.producto(p.id).stock, -2);
  const orig = n._mover; n._mover = () => { throw new Error('corte'); }; a.throws(() => n.vender(admin, { items: [{ producto_id: p.id, cantidad: 1 }], metodo: 'efectivo', acepta_negativo: true })); n._mover = orig; a.equal(n.ventas().length, 1);
});
T('credito: abonos, saldo y orden de anulacion', ({ n, admin, prod }) => {
  const p = prod({ precio_c: 1000, itbms: 0, stock_inicial: 5 }), c = n.guardarCliente(admin, { cedula: '4-1-1', nombre: 'Ana' }); n.abrirCaja(admin, { inicial_c: 0 });
  a.throws(() => n.vender(admin, { items: [{ producto_id: p.id, cantidad: 1 }], metodo: 'credito' }), /cliente/);
  const v = n.vender(admin, { items: [{ producto_id: p.id, cantidad: 2 }], metodo: 'credito', cliente_id: c.id }), d = n.deudas({ tipo: 'credito' })[0]; a.equal(d.saldo_c, 2000); a.equal(d.vence, '2027-01-09'); a.equal(n.cajaActual().resumen.esperado_c, 0);
  const ab = n.abonar(admin, { deuda_id: d.id, monto_c: 500, metodo: 'efectivo' }); a.equal(ab.saldo_c, 1500); a.equal(n.cajaActual().resumen.esperado_c, 500);
  a.throws(() => n.abonar(admin, { deuda_id: d.id, monto_c: 1501, metodo: 'efectivo' }), /saldo/); a.throws(() => n.anularVenta(admin, { id: v.id, motivo: 'x' }), cod('tiene_abonos'));
  n.anularAbono(admin, { id: ab.id, motivo: 'x' }); n.anularVenta(admin, { id: v.id, motivo: 'x' }); a.equal(n.cajaActual().resumen.esperado_c, 0); a.equal(n.producto(p.id).stock, 5); a.equal(n.deudas({ tipo: 'credito', todas: true }).length, 0);
});
T('anular venta de un dia cerrado no toca ese cierre: la devolucion sale de hoy', ({ n, admin, prod, reloj }) => {
  const p = prod({ itbms: 0, stock_inicial: 5 }), c = n.abrirCaja(admin, { inicial_c: 0 }), v = n.vender(admin, { items: [{ producto_id: p.id, cantidad: 1 }], metodo: 'efectivo' }); n.cerrarCaja(admin, { id: c.id, contado_c: 1000 }); reloj.t += DIA;
  n.abrirCaja(admin, { inicial_c: 5000 }); n.anularVenta(admin, { id: v.id, motivo: 'devolvio' }); a.equal(n.cajaActual().resumen.esperado_c, 4000); const viejo = n.cajas()[1]; a.equal(viejo.esperado_c, 1000); a.equal(viejo.descuadre_c, 0);
});
T('compra pagada de caja: salida, CxP por el resto y anulacion', ({ n, admin, prod, prov, reloj }) => {
  const p = prod(); a.throws(() => n.crearEntrada(admin, { proveedor_id: prov.id, items: [{ producto_id: p.id, bultos: 1, costo_bulto: 10 }], pagado_c: 500, metodo_pago: 'efectivo' }), cod('caja_cerrada'));
  const cj = n.abrirCaja(admin, { inicial_c: 2000 }); a.throws(() => n.crearEntrada(admin, { proveedor_id: prov.id, items: [{ producto_id: p.id, bultos: 10, costo_bulto: 10 }], pagado_c: 2500, metodo_pago: 'efectivo' }), cod('sin_efectivo')); a.equal(n.producto(p.id).stock, 0);
  const e = n.crearEntrada(admin, { proveedor_id: prov.id, factura: 'F9', items: [{ producto_id: p.id, bultos: 1, costo_bulto: 10 }], pagado_c: 500, metodo_pago: 'efectivo' }); a.equal(n.cajaActual().resumen.esperado_c, 1500); const d = n.deudas({ tipo: 'cxp' })[0]; a.equal(d.saldo_c, 570);
  a.throws(() => n.crearEntrada(admin, { proveedor_id: prov.id, factura: 'f9', items: [{ producto_id: p.id, bultos: 1, costo_bulto: 10 }] }), cod('factura_repetida'));
  n.cerrarCaja(admin, { id: cj.id, contado_c: 1500 }); reloj.t += DIA; n.abrirCaja(admin, { inicial_c: 0 }); n.anularEntrada(admin, { id: e.id, motivo: 'x' }); a.equal(n.cajaActual().resumen.esperado_c, 500); a.equal(n.producto(p.id).stock, 0);
});
T('ITBMS: apagado no cobra, lo pagado al proveedor es costo, y prender no toca ventas viejas', ({ n, admin, prod, prov }) => {
  const p = prod({ stock_inicial: 0, precio_c: 1500 }), ex = prod({ itbms: 0 }), ent = (q) => n.previsualizarEntrada({ items: [{ producto_id: q.id, bultos: 1, costo_bulto: 10, itbms: 7 }] }).items[0].costo_unit;
  a.equal(ent(p), 10); a.equal(ent(ex), 10.7, 'si se vende exento no hay credito fiscal');
  a.throws(() => n.cambiarRegimen(admin, { contribuyente: false }), /confirmar/); n.cambiarRegimen(admin, { contribuyente: false, confirmo: true }); a.equal(ent(p), 10.7);
  n.crearEntrada(admin, { proveedor_id: prov.id, items: [{ producto_id: p.id, bultos: 5, costo_bulto: 10 }] }); a.equal(n.producto(p.id).costo, 10.7); n.abrirCaja(admin, { inicial_c: 0 });
  const v = n.vender(admin, { items: [{ producto_id: p.id, cantidad: 1 }], metodo: 'efectivo' }); a.equal(v.itbms_c, 0); a.equal(v.total_c, 1500); a.equal(n.producto(p.id).itbms, 7, 'el producto recuerda su tasa');
  n.cambiarRegimen(admin, { contribuyente: true, confirmo: true }); a.equal(n.venta(v.id).total_c, 1500); a.equal(n.vender(admin, { items: [{ producto_id: p.id, cantidad: 1 }], metodo: 'efectivo' }).total_c, 1605);
  const r = n.resumenItbms({ mes: '2026-12' }); a.deepEqual(r.ventas.map((x) => [x.tasa, x.base_c, x.itbms_c]), [[0, 1500, 0], [7, 1500, 105]]); a.equal(r.compras.itbms_c, 350);
  const e = n.crearUsuario(admin, { nombre: 'E', pin: '7391', rol: 'cajero' }); a.throws(() => n.cambiarRegimen(e, { contribuyente: false, confirmo: true }), cod('permiso'));
});
T('limite de $36,000: suma alquileres y ventas fuera del POS, avisa al 80% y al pasarlo', ({ n, admin, prod }) => {
  const p = prod({ precio_c: 100000, es_servicio: 1 }); n.cambiarRegimen(admin, { contribuyente: false, confirmo: true, otros_ingresos_mes_c: 50000, ingresos_fuera_c: 2000000 }); n.abrirCaja(admin, { inicial_c: 0 });
  a.equal(n.regimenItbms().anio_c, 2600000); a.equal(n.regimenItbms().pct, 72);
  n.vender(admin, { items: [{ producto_id: p.id, cantidad: 3 }], metodo: 'yappy' }); a.equal(n.regimenItbms().nivel, 'medio');
  n.vender(admin, { items: [{ producto_id: p.id, cantidad: 7 }], metodo: 'yappy' }); a.equal(n.regimenItbms().anio_c, 3600000); a.notEqual(n.regimenItbms().nivel, 'alto', 'exactamente 36,000 no lo supera');
  const v = n.vender(admin, { items: [{ producto_id: p.id, cantidad: 1 }], metodo: 'yappy' }); a.equal(n.regimenItbms().nivel, 'alto'); n.anularVenta(admin, { id: v.id, motivo: 'x' }); a.notEqual(n.regimenItbms().nivel, 'alto');
});
T('kardex siempre cuadra con el stock (300 operaciones al azar)', ({ n, admin, prod, prov, reloj }) => {
  let s = 7; const r = (m) => (s = (s * 1103515245 + 12345) % 2147483648) % m; const ps = [1, 2, 3].map(() => prod({ stock_inicial: 20, costo: 3 })), vs = [], es = [], as = [];
  n.abrirCaja(admin, { inicial_c: 100000 });
  for (let i = 0; i < 300; i++) {
    const p = ps[r(3)], k = r(7);
    if (k < 3) vs.push(n.vender(admin, { items: [{ producto_id: p.id, cantidad: 1 + r(4) }], metodo: ['efectivo', 'yappy'][r(2)], acepta_negativo: true }).id);
    else if (k === 3) es.push(n.crearEntrada(admin, { proveedor_id: prov.id, items: [{ producto_id: p.id, bultos: 1 + r(9), factor: 1 + r(3), costo_bulto: 1 + r(12) }] }).id);
    else if (k === 4) { const q = n.producto(p.id).stock; as.push(n.ajustar(admin, { producto_id: p.id, tipo: 'Conteo físico', nueva: q === 5 ? 6 : 5, motivo: 'c' }).id); }
    else if (k === 5 && vs.length) n.anularVenta(admin, { id: vs.splice(r(vs.length), 1)[0], motivo: 'x' });
    else if (k === 6 && es.length) n.anularEntrada(admin, { id: es.splice(r(es.length), 1)[0], motivo: 'x' });
  }
  for (const p of ps) { const q = n.producto(p.id), m = n.b.uno('SELECT SUM(cantidad) s FROM movimientos WHERE producto_id=?', p.id).s; a.equal(q.stock, Math.round(m * 1000) / 1000); a.equal(q.costo, n._recalcularCosto(p.id)); a.ok(q.costo > 0); }
  a.equal(n.cajaActual().resumen.esperado_c, 100000 + n.b.uno("SELECT COALESCE(SUM(monto_c),0) s FROM venta_pagos p JOIN ventas v ON v.id=p.venta_id WHERE v.anulada=0 AND p.metodo='efectivo'").s);
});
