'use strict';
// Servidor local: sirve la pagina de la PC y la del telefono (por WiFi) y expone la API.
// Paso 0: solo lo minimo para probar SQLite, la camara del telefono y la exportacion a Factura Libre.

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { abrir, aFormatoExport } = require('./db');
const { exportarProductos } = require('./export/factura-libre');

const PUBLIC = path.join(__dirname, '..', 'public');
const MAX_FOTO = 15 * 1024 * 1024;
const TIPOS_FOTO = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp',
  'image/heic': '.heic', 'image/heif': '.heif', 'application/pdf': '.pdf' };
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };

function ipsLocales() {
  const out = [];
  for (const lista of Object.values(os.networkInterfaces())) {
    for (const i of lista || []) if (i.family === 'IPv4' && !i.internal) out.push(i.address);
  }
  return out;
}

function leerCuerpo(req, max) {
  return new Promise((resolve, reject) => {
    const partes = []; let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > max) { reject(Object.assign(new Error('Archivo demasiado grande'), { status: 413 })); req.destroy(); return; }
      partes.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(partes)));
    req.on('error', reject);
  });
}

function json(res, status, obj) {
  const b = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': MIME['.json'], 'Content-Length': Buffer.byteLength(b) });
  res.end(b);
}

function crearServidor({ dataDir, puerto = 3030, host = '0.0.0.0' }) {
  const bd = abrir(dataDir);
  const dirFotos = path.join(dataDir, 'fotos');
  fs.mkdirSync(dirFotos, { recursive: true });

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      const ruta = url.pathname;

      if (req.method === 'GET' && ruta === '/api/estado') {
        return json(res, 200, { ok: true, version: '11.0.0-step0', ips: ipsLocales(), puerto });
      }
      if (req.method === 'GET' && ruta === '/api/productos') {
        return json(res, 200, bd.listarProductos());
      }
      if (req.method === 'POST' && ruta === '/api/productos') {
        const p = JSON.parse((await leerCuerpo(req, 100 * 1024)).toString('utf8'));
        if (!p.sku || !p.nombre || !Number.isFinite(Number(p.precio))) {
          return json(res, 400, { ok: false, error: 'sku, nombre y precio son obligatorios' });
        }
        bd.guardarProducto(p);
        return json(res, 200, { ok: true });
      }
      if (req.method === 'GET' && ruta === '/api/export/factura-libre') {
        const r = await exportarProductos(bd.listarProductos().map(aFormatoExport));
        if (!r.ok) return json(res, 422, { ok: false, errores: r.errores });
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': 'attachment; filename="productos_factura_libre.xlsx"',
          'Content-Length': r.buffer.length,
        });
        return res.end(r.buffer);
      }
      if (req.method === 'POST' && ruta === '/api/foto') {
        const tipo = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        const ext = TIPOS_FOTO[tipo];
        if (!ext) return json(res, 415, { ok: false, error: 'Tipo de archivo no permitido: ' + tipo });
        const cuerpo = await leerCuerpo(req, MAX_FOTO);
        if (!cuerpo.length) return json(res, 400, { ok: false, error: 'Archivo vacio' });
        const nombre = new Date().toISOString().replace(/[:.]/g, '-') + '_' + Math.random().toString(36).slice(2, 7) + ext;
        fs.writeFileSync(path.join(dirFotos, nombre), cuerpo);
        const id = bd.registrarFoto(nombre, cuerpo.length);
        return json(res, 200, { ok: true, id: Number(id), archivo: nombre, bytes: cuerpo.length });
      }
      if (req.method === 'GET' && ruta === '/api/fotos') {
        return json(res, 200, bd.listarFotos());
      }

      // Archivos estaticos de /public (sin salirse de la carpeta).
      if (req.method === 'GET') {
        const nombre = ruta === '/' ? 'index.html' : ruta === '/movil' ? 'movil.html' : ruta.slice(1);
        const archivo = path.join(PUBLIC, nombre);
        if (archivo.startsWith(PUBLIC + path.sep) && fs.existsSync(archivo) && fs.statSync(archivo).isFile()) {
          const data = fs.readFileSync(archivo);
          res.writeHead(200, { 'Content-Type': MIME[path.extname(archivo)] || 'application/octet-stream' });
          return res.end(data);
        }
      }
      json(res, 404, { ok: false, error: 'No encontrado' });
    } catch (e) {
      json(res, e.status || 500, { ok: false, error: e.message });
    }
  });

  return {
    bd, server,
    iniciar: () => new Promise((resolve) => server.listen(puerto, host, () => resolve(server.address().port))),
    detener: () => new Promise((resolve) => server.close(() => { bd.cerrar(); resolve(); })),
  };
}

module.exports = { crearServidor, ipsLocales };

if (require.main === module) {
  const dataDir = process.env.CGV_DATA || path.join(__dirname, '..', 'data');
  const s = crearServidor({ dataDir, puerto: Number(process.env.CGV_PORT) || 3030 });
  s.iniciar().then((p) => {
    console.log('CGV POS paso 0 en http://localhost:' + p);
    for (const ip of ipsLocales()) console.log('Telefono (misma WiFi): http://' + ip + ':' + p + '/movil');
  });
}
