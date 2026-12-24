'use strict';
// Bandeja de facturas de proveedor. Nada de lo que entra aqui toca el inventario:
// solo cambia existencias cuando una persona revisa las lineas y aprueba.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { exigir, texto, norm, numero } = require('../core/util');
const { leerXml, cufeDe } = require('./xml');
const { leerPdf } = require('./pdf');
const { leerFoto, apagar } = require('./foto');
const LEYENDO = 'Leyendo la imagen…';

const TIPOS = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic', 'image/heif': '.heif', 'text/xml': '.xml', 'application/xml': '.xml' };
// Se mira el contenido, no el nombre: los telefonos a veces mandan el tipo mal o vacio.
function detectar(b) {
  const h = b.subarray(0, 16);
  if (h.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (h[0] === 0xff && h[1] === 0xd8) return 'image/jpeg';
  if (h.subarray(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (h.subarray(0, 4).toString('latin1') === 'RIFF' && h.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (h.subarray(4, 8).toString('latin1') === 'ftyp' && /hei|hev|mif|msf/.test(h.subarray(8, 12).toString('latin1'))) return 'image/heic';
  if (/^\s*</.test(b.subarray(0, 200).toString('utf8').replace(/^\uFEFF/, ''))) return 'application/xml';
  return null;
}
const vacia = (metodo, avisos = []) => ({ metodo, cufe: null, proveedor: { nombre: '', ruc: '' }, factura: '', fecha: '', sub_c: 0, itbms_c: 0, total_c: 0, lineas: [], avisos });

class Bandeja {
  constructor(nucleo, dir) { this.n = nucleo; this.b = nucleo.b; this.leyendo = new Map(); this.cerrada = false; this.dir = path.join(dir, 'facturas'); fs.mkdirSync(this.dir, { recursive: true }); }

  async recibir(u, buffer) {
    exigir(buffer.length, 'El archivo está vacío');
    const mime = detectar(buffer); exigir(mime, 'Solo se aceptan XML, PDF o fotos (JPG, PNG, HEIC)');
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');
    const ya = this.b.uno("SELECT id,estado FROM bandeja WHERE hash=? AND estado<>'descartada'", hash);
    if (ya) return { id: ya.id, repetida: true, estado: ya.estado };
    let d;
    if (mime === 'application/xml') d = leerXml(buffer);
    else if (mime === 'application/pdf') { try { d = await leerPdf(buffer); } catch (e) { if (e.codigo !== 'sin_texto') throw e; d = vacia('foto', [LEYENDO]); } }
    else d = vacia('foto', [LEYENDO]);
    const origen = { 'application/xml': 'xml', 'application/pdf': 'pdf' }[mime] || 'foto';
    if (d.cufe) {
      const e = this.b.uno('SELECT id FROM entradas WHERE cufe=? AND anulada=0', d.cufe);
      if (e) return { repetida: true, estado: 'aprobada', entrada_id: e.id };
      const p = this.b.uno("SELECT id,origen,datos FROM bandeja WHERE cufe=? AND estado='pendiente'", d.cufe);
      // Si ya estaba por QR o PDF y ahora llega el XML, el XML reemplaza los datos: es el exacto.
      if (p && (origen !== 'xml' || p.origen === 'xml')) return { id: p.id, repetida: true, estado: 'pendiente' };
      if (p) { const archivo = this._guardar(hash, mime, buffer); this.b.correr('UPDATE bandeja SET origen=?,archivo=?,mime=?,hash=?,datos=? WHERE id=?', origen, archivo, mime, hash, JSON.stringify(d), p.id); return { id: p.id, mejorada: true }; }
    }
    const archivo = this._guardar(hash, mime, buffer);
    const id = this.b.insertar('bandeja', { ts: this.n.ahora(), origen, archivo, mime, hash, cufe: d.cufe, datos: JSON.stringify(d), usuario_id: u.id });
    this.n.anotar(u, 'factura_recibida', { id, origen }); if (d.metodo === 'foto') this._leer(id, buffer, mime);
    return { id, origen, lineas: d.lineas.length, avisos: d.avisos };
  }
  // La foto se lee en segundo plano: el telefono no espera y la caja sigue vendiendo.
  _leer(id, buffer, mime) {
    const t = leerFoto(buffer, mime).catch((e) => vacia('foto', ['No se pudo leer la imagen (' + e.message + '). Escriba las líneas viéndola.'])).then((d) => {
      if (this.cerrada) return; const f = this.b.uno("SELECT datos FROM bandeja WHERE id=? AND estado='pendiente'", id); if (!f || JSON.parse(f.datos).metodo !== 'foto') return;
      if (d.cufe && (this.b.uno("SELECT 1 x FROM bandeja WHERE cufe=? AND id<>? AND estado<>'descartada'", d.cufe, id) || this.b.uno('SELECT 1 x FROM entradas WHERE cufe=? AND anulada=0', d.cufe))) d.avisos.unshift('OJO: parece que esta factura ya está en el sistema (mismo CUFE).');
      // El CUFE leido de una foto puede traer letras cambiadas: sirve de aviso, no de identificacion.
      d.cufe = null; this.b.correr('UPDATE bandeja SET datos=? WHERE id=?', JSON.stringify(d), id);
    }).finally(() => { if (this.leyendo.get(id) === t) this.leyendo.delete(id); });
    this.leyendo.set(id, t);
  }
  esperar(id) { return this.leyendo.get(Number(id)); }
  releer(id) { const r = this.n.buscarId('bandeja', id, 'La factura'); exigir(r.estado === 'pendiente' && r.archivo && r.mime !== 'application/xml', 'No hay imagen para leer'); if (!this.leyendo.has(r.id)) this._leer(r.id, fs.readFileSync(path.join(this.dir, r.archivo)), r.mime); }
  cerrar() { this.cerrada = true; return apagar(); }
  _guardar(hash, mime, buffer) { const f = hash.slice(0, 24) + TIPOS[mime]; fs.writeFileSync(path.join(this.dir, f), buffer); return f; }

  porQr(u, { codigo }) {
    const cufe = cufeDe(codigo); exigir(cufe, 'Ese código no es el QR de una factura electrónica');
    const e = this.b.uno('SELECT id FROM entradas WHERE cufe=? AND anulada=0', cufe); if (e) return { repetida: true, estado: 'aprobada', entrada_id: e.id };
    const p = this.b.uno("SELECT id FROM bandeja WHERE cufe=? AND estado='pendiente'", cufe); if (p) return { id: p.id, repetida: true, estado: 'pendiente' };
    const d = { ...vacia('qr', ['El QR solo identifica la factura; no trae los productos. Suba el XML o el PDF, o escriba las líneas.']), cufe };
    return { id: this.b.insertar('bandeja', { ts: this.n.ahora(), origen: 'qr', cufe, datos: JSON.stringify(d), usuario_id: u.id }), origen: 'qr' };
  }
  listar({ estado = 'pendiente' } = {}) {
    return this.b.todos('SELECT b.*,u.nombre usuario FROM bandeja b LEFT JOIN usuarios u ON u.id=b.usuario_id WHERE estado=? ORDER BY b.id DESC LIMIT 200', estado)
      .map((r) => { const d = JSON.parse(r.datos); return { id: r.id, ts: r.ts, origen: r.origen, mime: r.mime, usuario: r.usuario, entrada_id: r.entrada_id, proveedor: d.proveedor.nombre || d.proveedor.ruc, factura: d.factura, total_c: d.total_c, lineas: d.lineas.length, avisos: d.avisos.length, leyendo: this.leyendo.has(r.id) }; });
  }
  archivo(id) { const r = this.n.buscarId('bandeja', id, 'La factura'); exigir(r.archivo, 'Sin archivo', 'no_existe'); return { ruta: path.join(this.dir, r.archivo), mime: r.mime }; }

  // Devuelve la factura con el proveedor y el producto propuesto para cada linea.
  abrir(id) {
    const r = this.n.buscarId('bandeja', id, 'La factura'), d = JSON.parse(r.datos);
    const e = this.emparejar(d), limpio = (x) => texto(x).replace(/^[0\s-]+/, '');
    // El numero se compara sin ceros a la izquierda ni punto de facturacion ("001-0000004321" = "4321").
    const ya = e.proveedor_id && d.factura && r.estado === 'pendiente' && this.b.todos('SELECT id,factura FROM entradas WHERE proveedor_id=? AND anulada=0', e.proveedor_id).find((x) => x.factura && limpio(x.factura.split('-').pop()) === limpio(d.factura.split('-').pop()));
    if (ya) d.avisos.unshift(`OJO: ya hay una entrada de este proveedor con la factura ${ya.factura} (entrada ${ya.id}). Puede ser la misma.`);
    return { id: r.id, estado: r.estado, origen: r.origen, mime: r.mime, tiene_archivo: !!r.archivo, entrada_id: r.entrada_id, ...d, ...e };
  }
  emparejar(d, proveedor_id) {
    const prov = proveedor_id ? this.b.uno('SELECT * FROM proveedores WHERE id=?', Number(proveedor_id)) : ((d.proveedor.ruc && this.b.uno('SELECT * FROM proveedores WHERE ruc=?', d.proveedor.ruc)) || (d.proveedor.nombre && this.b.uno('SELECT * FROM proveedores WHERE nombre=?', d.proveedor.nombre)) || null);
    const todos = this.b.todos('SELECT id,sku,nombre,unidad FROM productos WHERE activo=1 AND es_servicio=0').map((p) => ({ ...p, pal: new Set(norm(p.nombre).split(' ')) }));
    const lineas = d.lineas.map((l) => {
      const dar = (id, factor, por, seguro) => { const p = this.n.producto(id); return { ...l, sugerido: { producto_id: p.id, sku: p.sku, nombre: p.nombre, factor, por, seguro } }; };
      if (prov) for (const [k, por] of [[l.codigo && 'C:' + norm(l.codigo), 'código del proveedor'], ['D:' + norm(l.descripcion), 'descripción conocida']]) {
        const a = k && this.b.uno('SELECT * FROM alias_proveedor WHERE proveedor_id=? AND clave=?', prov.id, k); if (a) return dar(a.producto_id, a.factor, por, true);
      }
      const g = l.gtin && this.b.uno('SELECT * FROM codigos WHERE codigo=?', l.gtin); if (g) return dar(g.producto_id, g.factor, 'código de barras', true);
      // Por parecido de nombre solo se sugiere; la persona tiene que confirmarlo.
      const pal = new Set(norm(l.descripcion).split(' ').filter((x) => x.length > 1)); let mejor = null, pts = 0;
      for (const p of todos) { let c = 0; for (const x of pal) if (p.pal.has(x)) c++; const s = c / Math.max(1, pal.size + p.pal.size - c); if (s > pts) { pts = s; mejor = p; } }
      return mejor && pts >= 0.4 ? dar(mejor.id, 1, 'nombre parecido', false) : { ...l, sugerido: null };
    });
    return { proveedor_id: prov ? prov.id : null, lineas };
  }
  descartar(u, { id, motivo }) {
    const r = this.n.buscarId('bandeja', id, 'La factura'); exigir(r.estado === 'pendiente', 'Esa factura ya fue procesada');
    this.b.tx(() => { this.b.correr("UPDATE bandeja SET estado='descartada' WHERE id=?", r.id); this.n.anotar(u, 'factura_descartada', { id: r.id, motivo: texto(motivo) }); });
  }

  _preparar(u, d, guardar) {
    const lineas = (d.lineas || []).filter((l) => !l.omitir);
    const items = lineas.map((l, n) => {
      let pid = l.producto_id;
      if (!pid && l.nuevo && guardar) { pid = this.n.guardarProducto(u, l.nuevo).id; l.producto_id = pid; }
      exigir(pid, `Línea ${n + 1} (${l.descripcion || 'sin descripción'}): falta elegir el producto`, 'sin_producto');
      const facturado = numero(l.cantidad, `Línea ${n + 1}: cantidad`, { mayorQue: 0 });
      const recibido = l.recibido === undefined || l.recibido === null || l.recibido === '' ? facturado : numero(l.recibido, `Línea ${n + 1}: recibido`);
      return { producto_id: pid, descripcion: l.descripcion, facturado, bultos: recibido, factor: l.factor || 1, costo_bulto: l.costo_bulto, itbms: l.itbms };
    });
    return items;
  }
  // Suma lo FACTURADO contra el total del papel; al inventario entra lo RECIBIDO.
  revisarSuma(d) {
    let s = 0; for (const l of d.lineas || []) { const imp = Math.round(Number((l.cantidad * l.costo_bulto * 100).toFixed(4))); s += imp + Math.round(imp * (Number(l.itbms) || 0) / 100); }
    return { suma_c: s, diferencia_c: Number(d.total_c) - s, cuadra: Math.abs(Number(d.total_c) - s) <= Math.max(2, (d.lineas || []).length) };
  }
  previsualizar(d) { return { ...this.n.previsualizarEntrada({ ...d, items: this._preparar(null, d, false) }), ...this.revisarSuma(d) }; }
  aprobar(u, d) {
    // Sin id es una factura escrita a mano desde cero: mismas reglas, sin documento.
    const r = d.id ? this.n.buscarId('bandeja', d.id, 'La factura') : { id: null, cufe: null, estado: 'pendiente' }; exigir(r.estado === 'pendiente', 'Esa factura ya fue procesada');
    exigir(d.confirmo === true, 'Falta la confirmación de la persona que revisó'); const s = this.revisarSuma(d);
    exigir(s.cuadra || d.acepta_diferencia, `Las líneas no cuadran con el total (diferencia $${(s.diferencia_c / 100).toFixed(2)})`, 'no_cuadra', s);
    return this.b.tx(() => {
      let prov = d.proveedor_id;
      if (!prov) { exigir(d.proveedor_nuevo && texto(d.proveedor_nuevo.nombre), 'Falta el proveedor'); prov = this.n.guardarProveedor(u, d.proveedor_nuevo).id; }
      const items = this._preparar(u, d, true), faltantes = items.filter((i) => i.bultos !== i.facturado).map((i) => `${i.descripcion}: facturado ${i.facturado}, recibido ${i.bultos}`);
      const e = this.n.crearEntrada(u, { ...d, proveedor_id: prov, cufe: r.cufe, items, notas: [texto(d.notas), faltantes.length ? 'DIFERENCIAS: ' + faltantes.join('; ') : ''].filter(Boolean).join(' | ') });
      // Aprende como le dice este proveedor a cada producto, para la proxima factura.
      for (const l of d.lineas) if (!l.omitir) for (const k of [l.codigo && 'C:' + norm(l.codigo), norm(l.descripcion) && 'D:' + norm(l.descripcion)]) {
        if (k) this.b.correr('INSERT INTO alias_proveedor(proveedor_id,clave,producto_id,factor) VALUES(?,?,?,?) ON CONFLICT(proveedor_id,clave) DO UPDATE SET producto_id=excluded.producto_id,factor=excluded.factor', prov, k, l.producto_id, Number(l.factor) || 1);
      }
      if (r.id) this.b.correr("UPDATE bandeja SET estado='aprobada',entrada_id=? WHERE id=?", e.id, r.id);
      return e;
    });
  }
}
module.exports = { Bandeja, detectar };
