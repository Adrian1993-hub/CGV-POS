'use strict';
// Base de datos SQLite (un solo archivo). Usa node:sqlite, incluido en Node 22+/Electron 45,
// asi no hace falta compilar modulos nativos. Si en la PC real no funciona, este es el
// unico archivo que cambia (se puede sustituir por better-sqlite3 con la misma interfaz).

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

function abrir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'cgv.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS productos (
      sku         TEXT PRIMARY KEY,
      nombre      TEXT NOT NULL,
      descripcion TEXT NOT NULL DEFAULT '',
      categoria   TEXT NOT NULL DEFAULT 'Productos',
      es_servicio INTEGER NOT NULL DEFAULT 0,
      precio      REAL NOT NULL,
      moneda      TEXT NOT NULL DEFAULT 'USD',
      impuesto    TEXT NOT NULL DEFAULT 'ITBMS7',
      unidad      TEXT NOT NULL DEFAULT 'und',
      barcode     TEXT NOT NULL DEFAULT '',
      stock       REAL NOT NULL DEFAULT 0,
      costo       REAL NOT NULL DEFAULT 0,
      creado      TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS fotos (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      archivo TEXT NOT NULL,
      bytes   INTEGER NOT NULL,
      creado  TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  return {
    db,
    listarProductos() {
      return db.prepare('SELECT * FROM productos ORDER BY sku').all();
    },
    guardarProducto(p) {
      db.prepare(`INSERT INTO productos (sku,nombre,descripcion,categoria,es_servicio,precio,moneda,impuesto,unidad,barcode,stock,costo)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(sku) DO UPDATE SET nombre=excluded.nombre, descripcion=excluded.descripcion,
          categoria=excluded.categoria, es_servicio=excluded.es_servicio, precio=excluded.precio,
          moneda=excluded.moneda, impuesto=excluded.impuesto, unidad=excluded.unidad,
          barcode=excluded.barcode, stock=excluded.stock, costo=excluded.costo`)
        .run(String(p.sku), String(p.nombre), String(p.descripcion || ''), String(p.categoria || 'Productos'),
          p.esServicio ? 1 : 0, Number(p.precio), String(p.moneda || 'USD'), String(p.impuesto || 'ITBMS7'),
          String(p.unidad || 'und'), String(p.barcode || ''), Number(p.stock || 0), Number(p.costo || 0));
    },
    registrarFoto(archivo, bytes) {
      return db.prepare('INSERT INTO fotos (archivo, bytes) VALUES (?,?)').run(archivo, bytes).lastInsertRowid;
    },
    listarFotos() {
      return db.prepare('SELECT * FROM fotos ORDER BY id DESC').all();
    },
    // Copia consistente de la base (usa VACUUM INTO, seguro con WAL).
    respaldar(destino) {
      fs.mkdirSync(path.dirname(destino), { recursive: true });
      if (fs.existsSync(destino)) throw new Error('El respaldo ya existe: ' + destino);
      db.exec(`VACUUM INTO '${destino.replace(/'/g, "''")}'`);
    },
    cerrar() { db.close(); },
  };
}

// Convierte una fila de la base al formato que espera el exportador.
function aFormatoExport(r) {
  return {
    sku: r.sku, nombre: r.nombre, descripcion: r.descripcion, categoria: r.categoria,
    esServicio: !!r.es_servicio, precio: r.precio, moneda: r.moneda, impuesto: r.impuesto,
    unidad: r.unidad, barcode: r.barcode,
  };
}

module.exports = { abrir, aFormatoExport };
