'use strict';
// Servidor local. La PC y los telefonos (por WiFi) usan la misma API: POST /api/<accion> con JSON.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const N = require('./core/nucleo');
const { ErrorNegocio, exigir } = require('./core/util');
const { Bandeja, detectar } = require('./facturas/bandeja');
const { exportarProductos, desdePos } = require('./export/factura-libre');
const { exportarAdministrativo } = require('./export/administrativo');

const VERSION = require('../package.json').version;
const PUBLIC = path.join(__dirname, '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8' };
const PDFJS = path.join(path.dirname(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')));
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const HORAS_SESION = 14;

function ipsLocales() {
  return Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
}
function leerCuerpo(req, max) {
  return new Promise((ok, mal) => {
    const p = []; let t = 0;
    req.on('data', (c) => { t += c.length; if (t > max) { mal(new ErrorNegocio('Archivo demasiado grande', 'tamano')); req.pause(); } else p.push(c); });
    req.on('end', () => ok(Buffer.concat(p))); req.on('error', mal);
  });
}

function crearServidor({ dataDir, puerto = 3030, host = '0.0.0.0', ahora = Date.now }) {
  const n = new N.Nucleo(dataDir, { ahora }), bandeja = new Bandeja(n, dataDir), sesiones = new Map();
  const plantillaAdm = path.join(dataDir, 'plantillas', 'administrativo.xlsx');
  const soloPc = (c) => exigir(c.local, 'Esto solo se puede hacer en la computadora del local', 'permiso');
  const rutaRespaldo = (f) => { exigir(n.b.listarRespaldos().some((r) => r.archivo === f), 'Ese respaldo no existe'); return path.join(dataDir, 'respaldos', f); };

  // Sin sesion
  const libres = {
    estado: (d, c) => ({ version: VERSION, inicio: n.necesitaInicio(), usuarios: n.usuarios().filter((u) => u.activo).map(({ id, nombre }) => ({ id, nombre })), ips: ipsLocales(), puerto: server.address().port, local: c.local }),
    iniciar: (d, c) => { soloPc(c); return sesion(n.iniciar(d)); },
    entrar: (d) => sesion(n.entrar(d)),
  };
  // Con sesion: (usuario, datos, contexto)
  const acciones = {
    yo: (u) => ({ usuario: u, cobra_itbms: n.cobraItbms(), listas: { metodos: N.METODOS, salidas: N.CATEGORIAS_SALIDA, ajustes: N.TIPOS_AJUSTE, unidades: N.UNIDADES, categorias: N.CATEGORIAS } }),
    salir: (u, d, c) => { sesiones.delete(c.token); }, cambiarPin: (u, d) => n.cambiarPin(u, d),
    usuarios: () => n.usuarios(), crearUsuario: (u, d) => n.crearUsuario(u, d),
    editarUsuario: (u, d) => { const r = n.editarUsuario(u, d); for (const [k, s] of sesiones) if (s.id === r.id && r.id !== u.id) sesiones.delete(k); return r; },
    tablero: (u) => { const t = n.tablero(); if (u.rol !== 'admin') delete t.itbms; return t; }, auditoria: (u) => { n.soloAdmin(u); return n.auditoria(); },
    productos: (u, d) => n.buscarProductos(d), producto: (u, d) => n.producto(d.id), porCodigo: (u, d) => n.porCodigo(d.codigo), guardarProducto: (u, d) => n.guardarProducto(u, d), kardex: (u, d) => n.kardex(d.id),
    clientes: () => n.clientes(), guardarCliente: (u, d) => n.guardarCliente(u, d), proveedores: () => n.proveedores(), guardarProveedor: (u, d) => n.guardarProveedor(u, d),
    caja: () => n.cajaActual(), cajas: () => n.cajas(), abrirCaja: (u, d) => n.abrirCaja(u, d), cerrarCaja: (u, d) => { const r = n.cerrarCaja(u, d); return { ...r, respaldo: respaldoAuto('cierre') }; },
    salidas: (u, d) => n.salidas(d), crearSalida: (u, d) => n.crearSalida(u, d), anularSalida: (u, d) => n.anularSalida(u, d),
    cotizar: (u, d) => n.cotizar(d.items), vender: (u, d) => n.vender(u, d), venta: (u, d) => n.venta(d.id), ventas: (u, d) => n.ventas(d), anularVenta: (u, d) => n.anularVenta(u, d),
    deudas: (u, d) => n.deudas(d), abonos: (u, d) => n.abonos(d.deuda_id), abonar: (u, d) => n.abonar(u, d), anularAbono: (u, d) => n.anularAbono(u, d),
    previsualizarEntrada: (u, d) => n.previsualizarEntrada(d), crearEntrada: (u, d) => n.crearEntrada(u, d), entradas: () => n.entradas(), entrada: (u, d) => n.entrada(d.id), anularEntrada: (u, d) => n.anularEntrada(u, d),
    ajustar: (u, d) => n.ajustar(u, d), ajustes: () => n.ajustes(), anularAjuste: (u, d) => n.anularAjuste(u, d),
    bandeja: (u, d) => bandeja.listar(d), facturaQr: (u, d) => bandeja.porQr(u, d), factura: async (u, d) => { await bandeja.esperar(d.id); return bandeja.abrir(d.id); }, leerFoto: async (u, d) => { bandeja.releer(d.id); await bandeja.esperar(d.id); return bandeja.abrir(d.id); }, previsualizarFactura: (u, d) => bandeja.previsualizar(d), aprobarFactura: (u, d) => bandeja.aprobar(u, d), descartarFactura: (u, d) => bandeja.descartar(u, d),
    config: (u) => { n.soloAdmin(u); return { itbms: n.regimenItbms(), dias_credito_cliente: n.b.config('dias_credito_cliente', '30'), carpeta_respaldo: n.b.config('carpeta_respaldo'), excel_admin: fs.existsSync(plantillaAdm), carpeta_datos: dataDir }; },
    guardarConfig: (u, d, c) => {
      n.soloAdmin(u); soloPc(c);
      if (d.carpeta_respaldo) exigir(path.isAbsolute(d.carpeta_respaldo), 'Escriba la ruta completa de la carpeta, por ejemplo C:\\Users\\CGV\\Google Drive\\Respaldos');
      exigir(d.dias_credito_cliente === undefined || /^\d{1,3}$/.test(String(d.dias_credito_cliente)), 'Días de crédito inválidos');
      n.b.tx(() => { for (const k of ['dias_credito_cliente', 'carpeta_respaldo']) if (d[k] !== undefined) n.b.ponerConfig(k, d[k]); n.anotar(u, 'config', d); });
    },
    cambiarRegimen: (u, d, c) => { soloPc(c); return n.cambiarRegimen(u, d); }, resumenItbms: (u, d) => { n.soloAdmin(u); return n.resumenItbms(d); },
    respaldos: (u) => { n.soloAdmin(u); return n.b.listarRespaldos(); }, respaldar: (u) => { n.soloAdmin(u); return n.b.respaldar('manual'); },
    compararRespaldo: (u, d) => { n.soloAdmin(u); return n.b.compararRespaldo(rutaRespaldo(d.archivo)); },
    restaurar: (u, d, c) => { n.soloAdmin(u); soloPc(c); const r = n.b.restaurar(rutaRespaldo(d.archivo), { aceptoPerder: d.acepto_perder === true }); n.anotar(null, 'restaurado', { archivo: d.archivo, por: u.nombre, previo: r.previo }); sesiones.clear(); return r; },
  };
  const descargas = {
    'factura-libre': async () => {
      const ps = n.b.todos('SELECT id FROM productos WHERE activo=1 ORDER BY sku').map((p) => desdePos(n.producto(p.id), n.cobraItbms()));
      exigir(ps.length, 'No hay productos para exportar');
      const r = await exportarProductos(ps); if (!r.ok) throw new ErrorNegocio('Hay productos que Factura Libre no aceptaría', 'fl', { errores: r.errores });
      return [`CGV_FacturaLibre_${n.hoy()}.xlsx`, r.buffer];
    },
    administrativo: async (u) => { n.soloAdmin(u); return [`CGV_Administrativo_${n.hoy()}.xlsx`, (await exportarAdministrativo(n, plantillaAdm)).buffer]; },
  };
  const subidas = {
    factura: (u, b) => bandeja.recibir(u, b),
    excel: async (u, b) => {
      n.soloAdmin(u); const tmp = plantillaAdm + '.tmp'; fs.mkdirSync(path.dirname(plantillaAdm), { recursive: true }); fs.writeFileSync(tmp, b);
      try { await exportarAdministrativo(n, tmp); } catch (e) { fs.rmSync(tmp, { force: true }); throw e.codigo ? e : new ErrorNegocio('Ese archivo no es un Excel (.xlsx) válido'); }
      fs.renameSync(tmp, plantillaAdm); return { ok: true };
    },
  };

  function sesion(usuario) { const token = crypto.randomBytes(24).toString('hex'); sesiones.set(token, { id: usuario.id, hasta: ahora() + HORAS_SESION * 3600e3 }); return { token, usuario }; }
  function respaldoAuto(motivo) { try { return n.b.respaldar(motivo); } catch (e) { return { aviso: 'No se pudo respaldar: ' + e.message }; } }
  function diario() { const u = n.b.listarRespaldos()[0]; if (!n.necesitaInicio() && (!u || ahora() - u.ts > 20 * 3600e3)) respaldoAuto('diario'); }
  diario(); const reloj = setInterval(diario, 3600e3); reloj.unref();

  const responder = (res, st, obj) => { const b = JSON.stringify(obj === undefined ? null : obj); res.writeHead(st, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(b), 'Cache-Control': 'no-store' }); res.end(b); };
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob: data:; connect-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'");
    try {
      // Solo se atiende por IP o localhost: evita que una pagina de internet apunte su dominio a esta PC.
      exigir(/^(localhost|\d+\.\d+\.\d+\.\d+)(:\d+)?$/.test(req.headers.host || ''), 'Dirección no permitida');
      const ruta = decodeURIComponent(new URL(req.url, 'http://x').pathname), ctx = { local: ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) };
      const m = /^\/(api|subir|bajar|archivo)\/([\w-]+)$/.exec(ruta);
      if (m) {
        const [, clase, que] = m;
        exigir(clase !== 'api' || req.method === 'POST', 'Método no permitido');
        // La sesion viaja en un encabezado (no en cookie), asi otra pagina no puede usarla.
        ctx.token = req.headers['x-sesion'];
        if (clase === 'api' && Object.hasOwn(libres, que)) return responder(res, 200, await libres[que](JSON.parse((await leerCuerpo(req, 1e5)).toString() || '{}'), ctx));
        const s = sesiones.get(ctx.token), u = s && s.hasta > ahora() && n.usuario(s.id);
        if (!u || !u.activo) return responder(res, 401, { error: 'Vuelva a entrar con su PIN', codigo: 'sesion' });
        if (u.debe_cambiar && !['yo', 'cambiarPin', 'salir'].includes(que)) return responder(res, 403, { error: 'Primero cambie su PIN', codigo: 'cambiar_pin' });
        if (clase === 'api' && Object.hasOwn(acciones, que)) return responder(res, 200, await acciones[que](u, JSON.parse((await leerCuerpo(req, 2e6)).toString() || '{}'), ctx));
        if (clase === 'subir' && req.method === 'POST' && Object.hasOwn(subidas, que)) return responder(res, 200, await subidas[que](u, await leerCuerpo(req, 25e6)));
        if (clase === 'bajar' && Object.hasOwn(descargas, que)) { const [nombre, b] = await descargas[que](u); res.writeHead(200, { 'Content-Type': XLSX, 'Content-Disposition': `attachment; filename="${nombre}"`, 'Content-Length': b.length }); return res.end(b); }
        if (clase === 'archivo') { const a = bandeja.archivo(que); res.writeHead(200, { 'Content-Type': a.mime === 'application/xml' ? 'text/plain; charset=utf-8' : a.mime }); return res.end(fs.readFileSync(a.ruta)); }
      }
      if (req.method === 'GET') {
        const pj = /^\/pdfjs\/(pdf(?:\.worker)?\.min\.mjs)$/.exec(ruta);
        if (pj) { res.writeHead(200, { 'Content-Type': MIME['.mjs'], 'Cache-Control': 'max-age=86400' }); return res.end(fs.readFileSync(path.join(PDFJS, pj[1]))); }
        const f = path.join(PUBLIC, ruta === '/' ? 'index.html' : ruta === '/movil' ? 'movil.html' : ruta);
        if (f.startsWith(PUBLIC + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }); return res.end(fs.readFileSync(f)); }
      }
      responder(res, 404, { error: 'No encontrado' });
    } catch (e) {
      if (!(e instanceof ErrorNegocio) && !(e instanceof SyntaxError)) console.error(e);
      if (res.headersSent) return res.destroy();
      if (e.codigo === 'tamano') res.setHeader('Connection', 'close');
      responder(res, e.status || (e instanceof SyntaxError ? 400 : 500), { error: e instanceof ErrorNegocio ? e.message : 'Error interno: ' + e.message, codigo: e.codigo, ...(e.extra ? { extra: e.extra } : {}) });
    }
  });
  return { nucleo: n, bandeja, server,
    iniciar: () => new Promise((ok, mal) => { server.once('error', mal); server.listen(puerto, host, () => ok(server.address().port)); }),
    detener: () => new Promise((ok) => { clearInterval(reloj); bandeja.cerrar(); server.close(() => { n.cerrar(); ok(); }); server.closeAllConnections(); }) };
}
module.exports = { crearServidor, ipsLocales, detectar };

if (require.main === module) {
  const s = crearServidor({ dataDir: process.env.CGV_DATA || path.join(__dirname, '..', 'data'), puerto: Number(process.env.CGV_PORT) || 3030 });
  s.iniciar().then((p) => { console.log('CGV POS en http://localhost:' + p); for (const ip of ipsLocales()) console.log(`Telefono (misma WiFi): http://${ip}:${p}/movil`); });
}
