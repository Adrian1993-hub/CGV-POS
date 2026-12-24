'use strict';
// Archivo SQLite: esquema, transacciones, respaldo y restauracion.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { exigir, enPanama } = require('./util');

const APP_ID = 0x43475631; // "CGV1": identifica que un archivo .db es de este programa

// Cada elemento sube la version del esquema en 1. Nunca se edita uno ya publicado: se agrega otro.
const MIGRACIONES = [`
CREATE TABLE config (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE usuarios (
  id INTEGER PRIMARY KEY, nombre TEXT NOT NULL UNIQUE COLLATE NOCASE, sal TEXT NOT NULL, pin_hash TEXT NOT NULL,
  rol TEXT NOT NULL CHECK (rol IN ('admin','cajero')), activo INTEGER NOT NULL DEFAULT 1,
  debe_cambiar INTEGER NOT NULL DEFAULT 0, fallos INTEGER NOT NULL DEFAULT 0, bloqueado_hasta INTEGER NOT NULL DEFAULT 0);
CREATE TABLE auditoria (id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, usuario_id INTEGER, accion TEXT NOT NULL, detalle TEXT NOT NULL);
CREATE TABLE proveedores (
  id INTEGER PRIMARY KEY, nombre TEXT NOT NULL UNIQUE COLLATE NOCASE, ruc TEXT NOT NULL DEFAULT '',
  telefono TEXT NOT NULL DEFAULT '', dias_credito INTEGER NOT NULL DEFAULT 30, notas TEXT NOT NULL DEFAULT '');
CREATE TABLE clientes (
  id INTEGER PRIMARY KEY, cedula TEXT NOT NULL UNIQUE COLLATE NOCASE, nombre TEXT NOT NULL,
  telefono TEXT NOT NULL DEFAULT '', direccion TEXT NOT NULL DEFAULT '');
CREATE TABLE productos (
  id INTEGER PRIMARY KEY, sku TEXT NOT NULL UNIQUE COLLATE NOCASE, nombre TEXT NOT NULL, descripcion TEXT NOT NULL DEFAULT '',
  categoria TEXT NOT NULL DEFAULT 'Sin categoría', subcategoria TEXT NOT NULL DEFAULT '', unidad TEXT NOT NULL DEFAULT 'und',
  tipo_venta TEXT NOT NULL DEFAULT 'unidad' CHECK (tipo_venta IN ('unidad','peso','variable')),
  es_servicio INTEGER NOT NULL DEFAULT 0, precio_c INTEGER NOT NULL CHECK (precio_c >= 0),
  itbms INTEGER NOT NULL DEFAULT 7 CHECK (itbms IN (0,7,10,15)), costo REAL NOT NULL DEFAULT 0,
  stock REAL NOT NULL DEFAULT 0, stock_inicial REAL NOT NULL DEFAULT 0, stock_minimo REAL NOT NULL DEFAULT 0,
  proveedor_id INTEGER REFERENCES proveedores(id), perecedero INTEGER NOT NULL DEFAULT 0, vencimiento TEXT,
  oferta_activa INTEGER NOT NULL DEFAULT 0, precio_oferta_c INTEGER, notas TEXT NOT NULL DEFAULT '', activo INTEGER NOT NULL DEFAULT 1);
-- Codigos de barras y alias. factor = unidades de stock que representa (12 si es el codigo de una caja de 12).
CREATE TABLE codigos (codigo TEXT PRIMARY KEY COLLATE NOCASE, producto_id INTEGER NOT NULL REFERENCES productos(id), factor REAL NOT NULL DEFAULT 1 CHECK (factor > 0));
CREATE INDEX i_codigos_prod ON codigos(producto_id);
-- Kardex: todo cambio de existencias o de costo pasa por aqui.
CREATE TABLE movimientos (
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, fecha TEXT NOT NULL, producto_id INTEGER NOT NULL REFERENCES productos(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('inicial','venta','entrada','ajuste','costo','anulacion')),
  cantidad REAL NOT NULL, costo_unit REAL, stock_despues REAL NOT NULL, costo_despues REAL NOT NULL,
  origen TEXT NOT NULL, origen_id INTEGER, revierte INTEGER REFERENCES movimientos(id), usuario_id INTEGER);
CREATE INDEX i_mov_prod ON movimientos(producto_id, id);
CREATE INDEX i_mov_origen ON movimientos(origen, origen_id);
CREATE TABLE cajas (
  id INTEGER PRIMARY KEY, fecha TEXT NOT NULL, abierta_ts INTEGER NOT NULL, abre_id INTEGER NOT NULL, inicial_c INTEGER NOT NULL,
  estado TEXT NOT NULL DEFAULT 'abierta' CHECK (estado IN ('abierta','sin_contar','cerrada')),
  cerrada_ts INTEGER, cierra_id INTEGER, esperado_c INTEGER, contado_c INTEGER, descuadre_c INTEGER, resumen TEXT,
  fl_numero TEXT NOT NULL DEFAULT '', cufe TEXT NOT NULL DEFAULT '', notas TEXT NOT NULL DEFAULT '');
CREATE UNIQUE INDEX una_caja_abierta ON cajas(estado) WHERE estado = 'abierta';
CREATE TABLE ventas (
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, fecha TEXT NOT NULL, caja_id INTEGER NOT NULL REFERENCES cajas(id),
  usuario_id INTEGER NOT NULL, cliente_id INTEGER REFERENCES clientes(id), metodo TEXT NOT NULL,
  sub_c INTEGER NOT NULL, itbms_c INTEGER NOT NULL, total_c INTEGER NOT NULL, recibido_c INTEGER NOT NULL DEFAULT 0,
  cambio_c INTEGER NOT NULL DEFAULT 0, referencia TEXT NOT NULL DEFAULT '', notas TEXT NOT NULL DEFAULT '',
  clave TEXT UNIQUE, anulada INTEGER NOT NULL DEFAULT 0, motivo_anulacion TEXT);
CREATE INDEX i_ventas_fecha ON ventas(fecha);
CREATE INDEX i_ventas_caja ON ventas(caja_id);
CREATE TABLE venta_items (
  id INTEGER PRIMARY KEY, venta_id INTEGER NOT NULL REFERENCES ventas(id), producto_id INTEGER NOT NULL REFERENCES productos(id),
  sku TEXT NOT NULL, nombre TEXT NOT NULL, cantidad REAL NOT NULL, precio_c INTEGER NOT NULL, itbms INTEGER NOT NULL,
  sub_c INTEGER NOT NULL, itbms_c INTEGER NOT NULL, costo REAL NOT NULL);
CREATE INDEX i_vi_venta ON venta_items(venta_id);
CREATE TABLE venta_pagos (venta_id INTEGER NOT NULL REFERENCES ventas(id), metodo TEXT NOT NULL, monto_c INTEGER NOT NULL);
CREATE INDEX i_vp_venta ON venta_pagos(venta_id);
CREATE TABLE entradas (
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, fecha TEXT NOT NULL, fecha_factura TEXT NOT NULL,
  proveedor_id INTEGER NOT NULL REFERENCES proveedores(id), factura TEXT NOT NULL DEFAULT '', cufe TEXT,
  tipo TEXT NOT NULL CHECK (tipo IN ('mercancia','solo_factura')), sub_c INTEGER NOT NULL, itbms_c INTEGER NOT NULL,
  total_c INTEGER NOT NULL, pagado_c INTEGER NOT NULL, metodo_pago TEXT NOT NULL DEFAULT '', usuario_id INTEGER NOT NULL,
  notas TEXT NOT NULL DEFAULT '', anulada INTEGER NOT NULL DEFAULT 0, motivo_anulacion TEXT);
CREATE UNIQUE INDEX cufe_unico ON entradas(cufe) WHERE cufe IS NOT NULL AND anulada = 0;
CREATE TABLE entrada_items (
  id INTEGER PRIMARY KEY, entrada_id INTEGER NOT NULL REFERENCES entradas(id), producto_id INTEGER NOT NULL REFERENCES productos(id),
  descripcion TEXT NOT NULL DEFAULT '', bultos REAL NOT NULL, factor REAL NOT NULL, cantidad REAL NOT NULL, costo_unit REAL NOT NULL);
CREATE INDEX i_ei_entrada ON entrada_items(entrada_id);
-- Deudas: 'credito' = nos deben; 'cxp' = debemos.
CREATE TABLE deudas (
  id INTEGER PRIMARY KEY, tipo TEXT NOT NULL CHECK (tipo IN ('credito','cxp')), fecha TEXT NOT NULL, vence TEXT NOT NULL,
  venta_id INTEGER REFERENCES ventas(id), entrada_id INTEGER REFERENCES entradas(id), cliente_id INTEGER REFERENCES clientes(id),
  proveedor_id INTEGER REFERENCES proveedores(id), concepto TEXT NOT NULL DEFAULT '', total_c INTEGER NOT NULL,
  pagado_c INTEGER NOT NULL DEFAULT 0, usuario_id INTEGER NOT NULL, anulada INTEGER NOT NULL DEFAULT 0);
CREATE TABLE abonos (
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, fecha TEXT NOT NULL, deuda_id INTEGER NOT NULL REFERENCES deudas(id),
  caja_id INTEGER REFERENCES cajas(id), metodo TEXT NOT NULL, monto_c INTEGER NOT NULL, usuario_id INTEGER NOT NULL,
  notas TEXT NOT NULL DEFAULT '', anulado INTEGER NOT NULL DEFAULT 0);
-- Dinero que sale (signo -1) o entra (signo +1) fuera de ventas y cobros. Solo 'efectivo' toca la gaveta.
CREATE TABLE salidas (
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, fecha TEXT NOT NULL, caja_id INTEGER REFERENCES cajas(id),
  signo INTEGER NOT NULL DEFAULT -1 CHECK (signo IN (-1,1)), categoria TEXT NOT NULL, descripcion TEXT NOT NULL, monto_c INTEGER NOT NULL,
  metodo TEXT NOT NULL, beneficiario TEXT NOT NULL DEFAULT '', origen TEXT NOT NULL DEFAULT 'manual', origen_id INTEGER,
  usuario_id INTEGER NOT NULL, anulada INTEGER NOT NULL DEFAULT 0, reversada INTEGER NOT NULL DEFAULT 0);
CREATE TABLE ajustes (
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, fecha TEXT NOT NULL, producto_id INTEGER NOT NULL REFERENCES productos(id),
  tipo TEXT NOT NULL, antes REAL NOT NULL, despues REAL NOT NULL, costo REAL NOT NULL, motivo TEXT NOT NULL,
  usuario_id INTEGER NOT NULL, anulado INTEGER NOT NULL DEFAULT 0);
-- Como llama cada proveedor a nuestros productos.
CREATE TABLE alias_proveedor (
  proveedor_id INTEGER NOT NULL REFERENCES proveedores(id), clave TEXT NOT NULL, producto_id INTEGER NOT NULL REFERENCES productos(id),
  factor REAL NOT NULL DEFAULT 1, PRIMARY KEY (proveedor_id, clave));
CREATE TABLE bandeja (
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, origen TEXT NOT NULL, archivo TEXT, mime TEXT, hash TEXT, cufe TEXT,
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','aprobada','descartada')),
  datos TEXT NOT NULL, entrada_id INTEGER REFERENCES entradas(id), usuario_id INTEGER);
CREATE INDEX i_bandeja_hash ON bandeja(hash);
`, `
-- Si el negocio cobraba ITBMS al momento de esa venta (para reimprimir el comprobante correcto).
ALTER TABLE ventas ADD COLUMN cobra_itbms INTEGER NOT NULL DEFAULT 1;
`];

function configurar(db) {
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
}
function migrar(db) {
  let v = db.prepare('PRAGMA user_version').get().user_version;
  exigir(v <= MIGRACIONES.length, 'La base es de una versión más nueva del programa. Actualice el programa.');
  for (; v < MIGRACIONES.length; v++) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(MIGRACIONES[v]);
      db.exec(`PRAGMA application_id = ${APP_ID}; PRAGMA user_version = ${v + 1}; COMMIT`);
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
}

const TABLAS_RESUMEN = ['productos', 'ventas', 'entradas', 'ajustes', 'deudas', 'abonos', 'salidas', 'cajas', 'clientes', 'proveedores'];
function resumir(db) {
  const conteo = {};
  for (const t of TABLAS_RESUMEN) conteo[t] = db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;
  return { ultima: db.prepare('SELECT COALESCE(MAX(ts),0) ts FROM auditoria').get().ts, conteo };
}

class Base {
  constructor(dir, { ahora = Date.now } = {}) {
    this.dir = dir; this.ahora = ahora; this.archivo = path.join(dir, 'cgv.db'); this.enTx = false;
    fs.mkdirSync(path.join(dir, 'respaldos'), { recursive: true });
    this.abrir();
  }
  abrir() { this.db = new DatabaseSync(this.archivo); configurar(this.db); migrar(this.db); }
  cerrar() { this.db.close(); }
  uno(sql, ...p) { return this.db.prepare(sql).get(...p); }
  todos(sql, ...p) { return this.db.prepare(sql).all(...p); }
  correr(sql, ...p) { return this.db.prepare(sql).run(...p); }
  insertar(tabla, obj) {
    const k = Object.keys(obj);
    return Number(this.correr(`INSERT INTO ${tabla} (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`, ...Object.values(obj)).lastInsertRowid);
  }
  // Todo o nada: si algo falla a mitad, no queda ni venta sin rebajar stock ni pago suelto.
  tx(fn) {
    if (this.enTx) return fn();
    this.db.exec('BEGIN IMMEDIATE'); this.enTx = true;
    try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; } finally { this.enTx = false; }
  }
  config(k, def = '') { const r = this.uno('SELECT v FROM config WHERE k=?', k); return r ? r.v : def; }
  ponerConfig(k, v) { this.correr('INSERT INTO config(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, String(v)); }

  // ---- Respaldo: copia el archivo completo, asi ninguna tabla se puede quedar por fuera ----
  respaldar(motivo = 'manual') {
    const nombre = `cgv_${enPanama(this.ahora()).slice(0, 19).replace(/[:T]/g, '-')}_${motivo}.db`;
    let destino = path.join(this.dir, 'respaldos', nombre);
    for (let i = 2; fs.existsSync(destino); i++) destino = path.join(this.dir, 'respaldos', nombre.replace('.db', `-${i}.db`));
    this.db.prepare('VACUUM INTO ?').run(destino);
    this.verificar(destino);
    const r = { archivo: path.basename(destino), ruta: destino, copia: null, aviso: null };
    const extra = this.config('carpeta_respaldo');
    if (extra) {
      try { fs.mkdirSync(extra, { recursive: true }); r.copia = path.join(extra, r.archivo); fs.copyFileSync(destino, r.copia); }
      catch (e) { r.copia = null; r.aviso = 'No se pudo copiar a la segunda carpeta: ' + e.message; }
    }
    this.podar(path.join(this.dir, 'respaldos')); if (r.copia) this.podar(extra);
    return r;
  }
  // Conserva los 60 respaldos automaticos mas recientes. Los manuales y los previos a restaurar no se borran.
  podar(carpeta) {
    fs.readdirSync(carpeta).filter((f) => /^cgv_[\d-]+_(diario|cierre)(-\d+)?\.db$/.test(f)).sort().reverse().slice(60)
      .forEach((f) => fs.rmSync(path.join(carpeta, f)));
  }
  listarRespaldos() {
    const d = path.join(this.dir, 'respaldos');
    return fs.readdirSync(d).filter((f) => f.endsWith('.db')).map((f) => { const s = fs.statSync(path.join(d, f)); return { archivo: f, bytes: s.size, ts: Math.round(s.mtimeMs) }; })
      .sort((a, b) => b.ts - a.ts);
  }
  verificar(ruta) {
    let d;
    try {
      d = new DatabaseSync(ruta, { readOnly: true });
      exigir(d.prepare('PRAGMA application_id').get().application_id === APP_ID, 'El archivo no es un respaldo de CGV POS');
      exigir(d.prepare('PRAGMA user_version').get().user_version <= MIGRACIONES.length, 'El respaldo es de una versión más nueva del programa');
      exigir(d.prepare('PRAGMA integrity_check').get().integrity_check === 'ok', 'El respaldo está dañado');
      return resumir(d);
    } catch (e) {
      if (e.codigo) throw e;
      exigir(false, 'El archivo no es un respaldo válido');
    } finally { if (d) d.close(); }
  }
  compararRespaldo(ruta) {
    const respaldo = this.verificar(ruta), actual = resumir(this.db);
    const perderia = {};
    for (const t of TABLAS_RESUMEN) if (actual.conteo[t] > respaldo.conteo[t]) perderia[t] = actual.conteo[t] - respaldo.conteo[t];
    return { respaldo, actual, actualMasNuevo: actual.ultima > respaldo.ultima, perderia };
  }
  restaurar(ruta, { aceptoPerder = false } = {}) {
    const c = this.compararRespaldo(ruta);
    exigir(!c.actualMasNuevo || aceptoPerder, 'Los datos actuales son más nuevos que el respaldo. Restaurar borraría lo registrado después.', 'datos_mas_nuevos', c);
    const previo = this.respaldar('antes-de-restaurar');
    const temporal = this.archivo + '.nuevo';
    fs.copyFileSync(ruta, temporal);
    this.db.close();
    try {
      for (const s of ['-wal', '-shm']) fs.rmSync(this.archivo + s, { force: true });
      fs.renameSync(temporal, this.archivo);
      this.abrir();
    } catch (e) {
      fs.copyFileSync(previo.ruta, this.archivo); this.abrir(); throw e;
    }
    return { previo: previo.archivo, ...c };
  }
}
module.exports = { Base };
