'use strict';
// Llena las 9 hojas *_RAW del Excel Administrativo. Si el usuario cargo su propio Excel, se
// conservan sus demas hojas (Dashboard, Inquilinos, Activos...) y solo se reescriben las RAW.
// Montos en dolares, fechas reales de Excel con formato "Mmm d, yyyy".
const fs = require('fs');
const ExcelJS = require('exceljs');
const { exigir, horaPanama, r4 } = require('../core/util');

const F_FECHA = 'mmm d, yyyy';
const dol = (c) => (c === null || c === undefined ? null : c / 100);
const fecha = (s) => (s ? new Date(s + 'T00:00:00Z') : null);
const si = (v) => (v ? 'Sí' : 'No');
const estado = (d) => (d.pagado_c >= d.total_c ? 'Pagado' : d.pagado_c > 0 ? 'Parcial' : 'Pendiente');

const HOJAS = {
  VENTAS_RAW: ['Fecha', 'ID Venta', 'Hora', 'Cajero', 'SKU', 'Producto', 'Categoría', 'Cantidad', 'Precio Unit', 'Subtotal', 'ITBMS %', 'ITBMS Monto', 'Total', 'Método Pago', 'Efectivo Recibido', 'Cambio', 'Cliente Cédula', 'Cliente Nombre', 'Notas', 'Costo Total'],
  PRODUCTOS_RAW: ['SKU', 'Nombre', 'Alias', 'Categoría', 'Subcategoría', 'Unidad', 'Tipo Venta', 'Precio Venta', 'Costo Unitario', 'Margen %', 'ITBMS %', 'Proveedor', 'Stock Inicial', 'Stock Actual', 'Stock Mínimo', 'Perecedero', 'Vencimiento', 'Oferta Activa', 'Precio Oferta', 'Código Barras', 'Notas'],
  CIERRES_RAW: ['Fecha', 'Cajero Abre', 'Cajero Cierra', 'Monto Inicial', 'Ventas Efectivo', 'Parte Efec Mixtas', 'Abonos Crédito', 'Salidas Caja', 'Esperado Efectivo', 'Efectivo Físico', 'Descuadre', 'Yappy Día', 'Transf Día', 'ACH Día', 'Tarjeta Día', 'Crédito Día', 'N° Factura Libre', 'CUFE', 'Notas'],
  SALIDAS_RAW: ['Fecha', 'ID', 'Hora', 'Categoría', 'Descripción', 'Monto', 'Método', 'Beneficiario', 'Cajero', 'Anulada', 'Reversada', 'Notas'],
  ENTRADAS_RAW: ['Fecha', 'ID Entrada', 'Proveedor', 'N° Factura', 'Tipo', 'Subtotal', 'ITBMS', 'Total', 'Forma Pago', 'Pago Inicial', 'Saldo Pendiente', 'CxP Creada', 'Salida Caja Creada', 'Anulada', 'Cajero', 'Notas'],
  CXP_RAW: ['Fecha', 'ID', 'Proveedor', 'N° Factura', 'Concepto', 'Total', 'Abonado', 'Saldo Pendiente', 'Estado', 'Fecha Vencimiento', 'Días Mora', 'Última Acción', 'Cajero', 'Notas'],
  CREDITOS_RAW: ['Fecha Venta', 'ID Crédito', 'Cédula', 'Cliente', 'Teléfono', 'Total', 'Abonado', 'Saldo Pendiente', 'Estado', 'Fecha Vencimiento', 'Días Mora', 'Último Abono', 'Cajero Otorga', 'Notas'],
  AJUSTES_RAW: ['Fecha', 'ID Ajuste', 'SKU', 'Producto', 'Tipo Ajuste', 'Cantidad Anterior', 'Cantidad Nueva', 'Diferencia', 'Costo Unit', 'Impacto Costo', 'Motivo', 'Responsable', 'Anulado', 'Notas'],
  ABONOS_RAW: ['Fecha', 'ID Abono', 'Tipo', 'ID Origen', 'Cliente/Proveedor', 'Monto', 'Método Pago', 'Recibido Por', 'Notas'],
};

function filas(n) {
  const b = n.b, hoy = n.hoy(), f = {};
  let ant = null;
  f.VENTAS_RAW = b.todos(`SELECT v.*,i.sku,i.nombre,i.cantidad,i.precio_c,i.sub_c isub,i.itbms,i.itbms_c iitb,i.costo,p.categoria,u.nombre cajero,c.cedula,c.nombre cliente
    FROM venta_items i JOIN ventas v ON v.id=i.venta_id JOIN productos p ON p.id=i.producto_id LEFT JOIN usuarios u ON u.id=v.usuario_id LEFT JOIN clientes c ON c.id=v.cliente_id
    WHERE v.anulada=0 ORDER BY v.id,i.id`).map((x) => {
    // Recibido y cambio van solo en la primera linea de cada venta, para que al sumar la columna no se repitan.
    const primera = x.id !== ant; ant = x.id;
    return [fecha(x.fecha), x.id, horaPanama(x.ts), x.cajero, x.sku, x.nombre, x.categoria, x.cantidad, dol(x.precio_c), dol(x.isub), x.itbms / 100, dol(x.iitb), dol(x.isub + x.iitb), x.metodo, primera ? dol(x.recibido_c) : null, primera ? dol(x.cambio_c) : null, x.cedula, x.cliente, [x.referencia, x.notas].filter(Boolean).join(' | '), r4(x.costo * x.cantidad)];
  });
  const cods = new Map(); for (const c of b.todos('SELECT * FROM codigos ORDER BY factor,codigo')) cods.set(c.producto_id, [...(cods.get(c.producto_id) || []), c.codigo]);
  f.PRODUCTOS_RAW = b.todos('SELECT p.*,v.nombre proveedor FROM productos p LEFT JOIN proveedores v ON v.id=p.proveedor_id WHERE p.activo=1 ORDER BY p.sku').map((p) => {
    const c = cods.get(p.id) || [];
    return [p.sku, p.nombre, c.slice(1).join(', '), p.categoria, p.subcategoria, p.unidad, p.tipo_venta, dol(p.precio_c), p.costo, p.precio_c && p.costo ? r4(1 - p.costo * 100 / p.precio_c) : null, p.itbms / 100, p.proveedor, p.stock_inicial, p.stock, p.stock_minimo, si(p.perecedero), fecha(p.vencimiento), si(p.oferta_activa), dol(p.precio_oferta_c), c[0] || null, p.notas];
  });
  f.CIERRES_RAW = b.todos("SELECT c.*,a.nombre abre,z.nombre cierra FROM cajas c LEFT JOIN usuarios a ON a.id=c.abre_id LEFT JOIN usuarios z ON z.id=c.cierra_id WHERE c.estado<>'abierta' ORDER BY c.id").map((c) => {
    const r = JSON.parse(c.resumen);
    return [fecha(c.fecha), c.abre, c.cierra, dol(c.inicial_c), dol(r.ventas.efectivo), dol(r.mixto_efectivo_c), dol(r.abonos_efectivo_c), dol(r.salidas_efectivo_c - r.ingresos_efectivo_c), dol(c.esperado_c), dol(c.contado_c), dol(c.descuadre_c), dol(r.ventas.yappy), dol(r.ventas.transferencia), dol(r.ventas.ach), dol(r.ventas.tarjeta), dol(r.credito_c), c.fl_numero, c.cufe, [c.estado === 'sin_contar' ? 'SIN CONTAR' : '', c.notas].filter(Boolean).join(' | ')];
  });
  // Los reversos y devoluciones de dias cerrados se omiten y su original sale como anulado:
  // asi el Flujo de Caja no descuenta dos veces el mismo dinero.
  f.SALIDAS_RAW = b.todos("SELECT s.*,u.nombre cajero FROM salidas s LEFT JOIN usuarios u ON u.id=s.usuario_id WHERE s.origen NOT IN ('reverso','venta') ORDER BY s.id")
    .map((s) => [fecha(s.fecha), s.id, horaPanama(s.ts), s.categoria, s.descripcion, dol(s.monto_c), s.metodo, s.beneficiario, s.cajero, si(s.anulada || s.reversada), si(s.reversada), null]);
  f.ENTRADAS_RAW = b.todos('SELECT e.*,p.nombre proveedor,u.nombre cajero,d.id did,d.total_c-d.pagado_c saldo FROM entradas e JOIN proveedores p ON p.id=e.proveedor_id LEFT JOIN usuarios u ON u.id=e.usuario_id LEFT JOIN deudas d ON d.entrada_id=e.id AND d.anulada=0 ORDER BY e.id')
    .map((e) => [fecha(e.fecha), e.id, e.proveedor, e.factura, e.tipo === 'mercancia' ? 'Mercancía' : 'Solo factura', dol(e.sub_c), dol(e.itbms_c), dol(e.total_c), e.pagado_c >= e.total_c ? e.metodo_pago : e.pagado_c ? 'parcial ' + e.metodo_pago : 'crédito', dol(e.pagado_c), dol(e.saldo || 0), si(e.did), si(e.pagado_c && e.metodo_pago === 'efectivo'), si(e.anulada), e.cajero, e.notas]);
  const deudas = (tipo) => b.todos(`SELECT d.*,c.cedula,c.nombre cliente,c.telefono,p.nombre proveedor,e.factura,u.nombre cajero,(SELECT MAX(fecha) FROM abonos a WHERE a.deuda_id=d.id AND a.anulado=0) ultimo
    FROM deudas d LEFT JOIN clientes c ON c.id=d.cliente_id LEFT JOIN proveedores p ON p.id=d.proveedor_id LEFT JOIN entradas e ON e.id=d.entrada_id LEFT JOIN usuarios u ON u.id=d.usuario_id WHERE d.anulada=0 AND d.tipo=? ORDER BY d.id`, tipo);
  const mora = (d) => (d.pagado_c < d.total_c && d.vence < hoy ? Math.round((fecha(hoy) - fecha(d.vence)) / 864e5) : 0);
  f.CXP_RAW = deudas('cxp').map((d) => [fecha(d.fecha), d.id, d.proveedor, d.factura, d.concepto, dol(d.total_c), dol(d.pagado_c), dol(d.total_c - d.pagado_c), estado(d), fecha(d.vence), mora(d), fecha(d.ultimo), d.cajero, null]);
  f.CREDITOS_RAW = deudas('credito').map((d) => [fecha(d.fecha), d.id, d.cedula, d.cliente, d.telefono, dol(d.total_c), dol(d.pagado_c), dol(d.total_c - d.pagado_c), estado(d), fecha(d.vence), mora(d), fecha(d.ultimo), d.cajero, null]);
  f.AJUSTES_RAW = b.todos('SELECT a.*,p.sku,p.nombre,u.nombre resp FROM ajustes a JOIN productos p ON p.id=a.producto_id LEFT JOIN usuarios u ON u.id=a.usuario_id WHERE a.anulado=0 ORDER BY a.id')
    .map((a) => [fecha(a.fecha), a.id, a.sku, a.nombre, a.tipo, a.antes, a.despues, r4(a.despues - a.antes), a.costo, r4((a.despues - a.antes) * a.costo), a.motivo, a.resp, 'No', null]);
  f.ABONOS_RAW = b.todos('SELECT a.*,d.tipo,c.nombre cliente,p.nombre proveedor,u.nombre recibe FROM abonos a JOIN deudas d ON d.id=a.deuda_id LEFT JOIN clientes c ON c.id=d.cliente_id LEFT JOIN proveedores p ON p.id=d.proveedor_id LEFT JOIN usuarios u ON u.id=a.usuario_id WHERE a.anulado=0 ORDER BY a.id')
    .map((a) => [fecha(a.fecha), a.id, a.tipo === 'credito' ? 'crédito' : 'cxp', a.deuda_id, a.cliente || a.proveedor, dol(a.monto_c), a.metodo, a.recibe, a.notas]);
  return f;
}

const formato = (h) => (/^(Fecha|Vencimiento|Último Abono|Última Acción)/.test(h) ? F_FECHA : /%$/.test(h) ? '0.0%' : /^(Precio|Subtotal|ITBMS|Total|Monto|Efectivo|Cambio|Costo|Ventas|Parte|Abonos|Abonado|Salidas|Esperado|Descuadre|Yappy|Transf|ACH|Tarjeta|Crédito Día|Pago Inicial|Saldo|Impacto)/.test(h) ? '#,##0.00' : null);

async function exportarAdministrativo(nucleo, plantilla) {
  const wb = new ExcelJS.Workbook(), conPlantilla = plantilla && fs.existsSync(plantilla);
  if (conPlantilla) await wb.xlsx.readFile(plantilla);
  const datos = filas(nucleo);
  for (const [nombre, enc] of Object.entries(HOJAS)) {
    let ws = wb.getWorksheet(nombre);
    if (!ws) {
      exigir(!conPlantilla, `Al Excel cargado le falta la hoja ${nombre}`);
      ws = wb.addWorksheet(nombre, { views: [{ state: 'frozen', ySplit: 1 }] });
      ws.getRow(1).values = enc; ws.columns.forEach((c, i) => { c.width = Math.max(12, enc[i].length + 3); });
      ws.getRow(1).eachCell((c) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } }; });
    }
    const real = enc.map((_, i) => ws.getRow(1).getCell(i + 1).value);
    for (let i = 0; i < enc.length; i++) {
      if (nombre === 'VENTAS_RAW' && enc[i] === 'Costo Total' && !real[i]) { ws.getRow(1).getCell(i + 1).value = enc[i]; continue; }
      exigir(real[i] === enc[i], `En ${nombre} la columna ${i + 1} debe llamarse "${enc[i]}"`);
    }
    for (let r = 2; r <= ws.rowCount; r++) { const fila = ws.getRow(r); if (fila.hasValues) for (let c = 1; c <= enc.length; c++) fila.getCell(c).value = null; }
    const fmts = enc.map(formato);
    datos[nombre].forEach((v, i) => {
      const fila = ws.getRow(i + 2);
      v.forEach((x, j) => { const c = fila.getCell(j + 1); c.value = x === '' || x === undefined ? null : x; c.numFmt = fmts[j] || 'General'; });
    });
  }
  wb.calcProperties.fullCalcOnLoad = true; // Excel recalcula todo al abrir
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), conPlantilla: !!conPlantilla, filas: Object.fromEntries(Object.entries(datos).map(([k, v]) => [k, v.length])) };
}
module.exports = { exportarAdministrativo, HOJAS };
