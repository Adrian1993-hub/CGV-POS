'use strict';
// Reglas del negocio: usuarios, inventario, ventas, caja, creditos, cuentas por pagar, compras y ajustes.
// Cada operacion corre en una transaccion y deja rastro en auditoria.
const crypto = require('crypto');
const { Base } = require('./base');
const U = require('./util');
const { exigir, enteroC, numero, texto, r3, r4, centavos } = U;

const METODOS = ['efectivo', 'yappy', 'transferencia', 'ach', 'tarjeta'];
// Los nombres coinciden con lo que buscan las formulas del Flujo de Caja del Excel Administrativo.
const CATEGORIAS_SALIDA = ['Pago a proveedor', 'Sueldos', 'Servicios públicos', 'Hipoteca', 'Compras menores', 'Impuestos',
  'Otros - Mantenimiento', 'Otros - Combustible / transporte', 'Otros - Retiro familiar', 'Otros'];
const TIPOS_AJUSTE = ['Merma', 'Vencido', 'Conteo físico', 'Uso interno', 'Regalo', 'Error de registro', 'Robo'];
const UNIDADES = ['und', 'kg', 'lb', 'l', 'm', 'm2', 'm3', 'Caja', 'Hora', 'Dia', 'Mes'];
const CATEGORIAS = ['Ferretería', 'Minisuper', 'Limpieza', 'Electricidad', 'Plomería', 'Construcción', 'Granos', 'Bebidas', 'Sin categoría'];

const hashPin = (pin, sal) => crypto.scryptSync(pin, sal, 32).toString('hex');

class Nucleo {
  constructor(dir, op = {}) { this.ahora = op.ahora || Date.now; this.b = new Base(dir, { ahora: this.ahora }); }
  cerrar() { this.b.cerrar(); }
  hoy() { return U.fechaPanama(this.ahora()); }
  anotar(u, accion, detalle = {}) {
    this.b.insertar('auditoria', { ts: this.ahora(), usuario_id: u ? u.id : null, accion, detalle: JSON.stringify(detalle) });
  }
  soloAdmin(u) { exigir(u && u.rol === 'admin', 'Solo un administrador puede hacer esto', 'permiso'); }
  buscarId(tabla, id, que) { const r = this.b.uno(`SELECT * FROM ${tabla} WHERE id=?`, Number(id) || 0); exigir(r, `${que} no existe`, 'no_existe'); return r; }

  // ================= Usuarios =================
  necesitaInicio() { return this.b.uno('SELECT COUNT(*) n FROM usuarios').n === 0; }
  validarPin(pin) {
    const p = texto(pin);
    exigir(/^\d{4,8}$/.test(p), 'El PIN debe tener de 4 a 8 dígitos');
    exigir(!/^(\d)\1+$/.test(p) && !'0123456789'.includes(p) && !'9876543210'.includes(p), 'Ese PIN es muy fácil de adivinar');
    return p;
  }
  // No existe PIN de fabrica: el primer uso obliga a crear el administrador.
  iniciar({ nombre, pin }) {
    exigir(this.necesitaInicio(), 'El programa ya tiene usuarios');
    return this.b.tx(() => this._nuevoUsuario(null, { nombre, pin, rol: 'admin' }, 0));
  }
  _nuevoUsuario(u, { nombre, pin, rol }, debe) {
    exigir(texto(nombre), 'Falta el nombre'); exigir(['admin', 'cajero'].includes(rol), 'Rol inválido');
    exigir(!this.b.uno('SELECT 1 x FROM usuarios WHERE nombre=?', texto(nombre)), 'Ya existe un usuario con ese nombre');
    const sal = crypto.randomBytes(16).toString('hex');
    const id = this.b.insertar('usuarios', { nombre: texto(nombre), sal, pin_hash: hashPin(this.validarPin(pin), sal), rol, debe_cambiar: debe });
    this.anotar(u || { id }, 'usuario_nuevo', { id, nombre: texto(nombre), rol });
    return this.usuario(id);
  }
  crearUsuario(u, d) { this.soloAdmin(u); return this.b.tx(() => this._nuevoUsuario(u, d, 1)); }
  usuario(id) { return this.b.uno('SELECT id,nombre,rol,activo,debe_cambiar FROM usuarios WHERE id=?', id); }
  usuarios() { return this.b.todos('SELECT id,nombre,rol,activo,debe_cambiar FROM usuarios ORDER BY nombre'); }
  entrar({ id, pin }) {
    const r = this.buscarId('usuarios', id, 'El usuario');
    exigir(r.activo, 'Usuario desactivado');
    const falta = r.bloqueado_hasta - this.ahora();
    exigir(falta <= 0, `Demasiados intentos. Espere ${Math.ceil(falta / 60000)} min.`, 'bloqueado');
    const ok = crypto.timingSafeEqual(Buffer.from(hashPin(texto(pin), r.sal)), Buffer.from(r.pin_hash));
    if (!ok) {
      const fallos = r.fallos + 1, bloquear = fallos >= 5;
      this.b.correr('UPDATE usuarios SET fallos=?, bloqueado_hasta=? WHERE id=?', bloquear ? 0 : fallos, bloquear ? this.ahora() + 5 * 60000 : 0, r.id);
      if (bloquear) this.anotar(r, 'pin_bloqueado');
      exigir(false, 'PIN incorrecto', 'pin');
    }
    this.b.correr('UPDATE usuarios SET fallos=0, bloqueado_hasta=0 WHERE id=?', r.id);
    return this.usuario(r.id);
  }
  cambiarPin(u, { actual, nuevo }) {
    this.entrar({ id: u.id, pin: actual }); exigir(texto(actual) !== texto(nuevo), 'El PIN nuevo debe ser distinto');
    return this._ponerPin(u, u.id, nuevo, 0);
  }
  _ponerPin(u, id, pin, debe) {
    const sal = crypto.randomBytes(16).toString('hex'), h = hashPin(this.validarPin(pin), sal);
    return this.b.tx(() => {
      this.b.correr('UPDATE usuarios SET sal=?, pin_hash=?, debe_cambiar=?, fallos=0, bloqueado_hasta=0 WHERE id=?', sal, h, debe, id);
      this.anotar(u, 'pin_cambiado', { id }); return this.usuario(id);
    });
  }
  editarUsuario(u, { id, rol, activo, pin }) {
    this.soloAdmin(u); const r = this.buscarId('usuarios', id, 'El usuario');
    return this.b.tx(() => {
      const nr = rol || r.rol, na = activo === undefined ? r.activo : (activo ? 1 : 0);
      exigir(['admin', 'cajero'].includes(nr), 'Rol inválido');
      this.b.correr('UPDATE usuarios SET rol=?, activo=? WHERE id=?', nr, na, r.id);
      exigir(this.b.uno("SELECT COUNT(*) n FROM usuarios WHERE rol='admin' AND activo=1").n > 0, 'Debe quedar al menos un administrador activo');
      if (pin) this._ponerPin(u, r.id, pin, 1);
      this.anotar(u, 'usuario_editado', { id: r.id, rol: nr, activo: na }); return this.usuario(r.id);
    });
  }

  // ================= Clientes y proveedores =================
  guardarCliente(u, d) {
    const f = { cedula: texto(d.cedula), nombre: texto(d.nombre), telefono: texto(d.telefono), direccion: texto(d.direccion) };
    exigir(f.cedula && f.nombre, 'Cédula y nombre son obligatorios');
    return this._guardarSimple(u, 'clientes', d.id, f, 'cedula', 'Ya existe un cliente con esa cédula');
  }
  guardarProveedor(u, d) {
    const f = { nombre: texto(d.nombre), ruc: texto(d.ruc), telefono: texto(d.telefono), dias_credito: Math.round(numero(d.dias_credito ?? 30, 'Días de crédito')), notas: texto(d.notas) };
    exigir(f.nombre, 'Falta el nombre del proveedor');
    return this._guardarSimple(u, 'proveedores', d.id, f, 'nombre', 'Ya existe un proveedor con ese nombre');
  }
  _guardarSimple(u, tabla, id, f, unico, msg) {
    return this.b.tx(() => {
      const otro = this.b.uno(`SELECT id FROM ${tabla} WHERE ${unico}=?`, f[unico]);
      exigir(!otro || otro.id === Number(id), msg);
      if (id) { this.buscarId(tabla, id, 'El registro'); this.b.correr(`UPDATE ${tabla} SET ${Object.keys(f).map((k) => k + '=?').join(',')} WHERE id=?`, ...Object.values(f), Number(id)); }
      else id = this.b.insertar(tabla, f);
      this.anotar(u, 'guardar_' + tabla, { id: Number(id), ...f });
      return this.buscarId(tabla, id, 'El registro');
    });
  }
  clientes() { return this.b.todos('SELECT * FROM clientes ORDER BY nombre'); }
  proveedores() { return this.b.todos('SELECT * FROM proveedores ORDER BY nombre'); }

  // ================= Productos y kardex =================
  producto(id) {
    const p = this.buscarId('productos', id, 'El producto');
    p.codigos = this.b.todos('SELECT codigo,factor FROM codigos WHERE producto_id=? ORDER BY factor,codigo', p.id);
    return p;
  }
  precioVigente(p) { return p.oferta_activa && p.precio_oferta_c > 0 ? p.precio_oferta_c : p.precio_c; }
  guardarProducto(u, d) {
    const f = {
      sku: texto(d.sku), nombre: texto(d.nombre), descripcion: texto(d.descripcion), categoria: texto(d.categoria) || 'Sin categoría',
      subcategoria: texto(d.subcategoria), unidad: texto(d.unidad) || 'und', tipo_venta: d.tipo_venta || 'unidad', es_servicio: d.es_servicio ? 1 : 0,
      precio_c: enteroC(d.precio_c, 'Precio'), itbms: Number(d.itbms), stock_minimo: numero(d.stock_minimo || 0, 'Stock mínimo'),
      proveedor_id: d.proveedor_id ? this.buscarId('proveedores', d.proveedor_id, 'El proveedor').id : null, perecedero: d.perecedero ? 1 : 0,
      vencimiento: texto(d.vencimiento) ? U.fechaValida(d.vencimiento, 'Vencimiento') : null, oferta_activa: d.oferta_activa ? 1 : 0,
      precio_oferta_c: d.precio_oferta_c ? enteroC(d.precio_oferta_c, 'Precio de oferta') : null, notas: texto(d.notas), activo: d.activo === undefined ? 1 : (d.activo ? 1 : 0),
    };
    exigir(f.sku && f.nombre, 'Código (SKU) y nombre son obligatorios');
    exigir([0, 7, 10, 15].includes(f.itbms), 'ITBMS inválido (0, 7, 10 o 15)');
    exigir(UNIDADES.includes(f.unidad), 'Unidad inválida'); exigir(['unidad', 'peso', 'variable'].includes(f.tipo_venta), 'Tipo de venta inválido');
    exigir(!f.oferta_activa || f.precio_oferta_c > 0, 'Falta el precio de oferta');
    const codigos = (d.codigos || []).map((c) => ({ codigo: texto(c.codigo), factor: numero(c.factor || 1, 'Unidades del código', { mayorQue: 0 }) })).filter((c) => c.codigo);
    return this.b.tx(() => {
      const otro = this.b.uno('SELECT id,nombre FROM productos WHERE sku=?', f.sku);
      exigir(!otro || otro.id === Number(d.id), `El código ${f.sku} ya es de "${otro && otro.nombre}"`);
      const enCodigos = this.b.uno('SELECT producto_id FROM codigos WHERE codigo=?', f.sku);
      exigir(!enCodigos || enCodigos.producto_id === Number(d.id), `El código ${f.sku} ya es código de barras de otro producto`);
      let id = Number(d.id) || 0;
      if (id) {
        const antes = this.producto(id);
        this.b.correr(`UPDATE productos SET ${Object.keys(f).map((k) => k + '=?').join(',')} WHERE id=?`, ...Object.values(f), id);
        this.anotar(u, 'producto_editado', { id, sku: f.sku, precio_antes_c: antes.precio_c, precio_c: f.precio_c });
        if (d.costo !== undefined && d.costo !== '' && r4(d.costo) !== antes.costo) {
          this.soloAdmin(u); this._mover(u, id, 'costo', 0, r4(numero(d.costo, 'Costo')), 'manual', null);
        }
      } else {
        id = this.b.insertar('productos', f);
        const stock = r3(numero(d.stock_inicial || 0, 'Stock inicial')), costo = r4(numero(d.costo || 0, 'Costo'));
        this.b.correr('UPDATE productos SET stock_inicial=? WHERE id=?', stock, id);
        if (stock || costo) this._mover(u, id, 'inicial', stock, costo, 'manual', null);
        this.anotar(u, 'producto_nuevo', { id, sku: f.sku, stock, costo });
      }
      if (d.codigos) {
        this.b.correr('DELETE FROM codigos WHERE producto_id=?', id);
        for (const c of codigos) this._agregarCodigo(id, c.codigo, c.factor);
      }
      return this.producto(id);
    });
  }
  _agregarCodigo(id, codigo, factor = 1) {
    const x = this.b.uno('SELECT p.id,p.nombre FROM codigos c JOIN productos p ON p.id=c.producto_id WHERE c.codigo=?', codigo)
      || this.b.uno('SELECT id,nombre FROM productos WHERE sku=? AND id<>?', codigo, id);
    exigir(!x || x.id === id, `El código ${codigo} ya es de "${x && x.nombre}"`);
    this.b.correr('INSERT OR REPLACE INTO codigos(codigo,producto_id,factor) VALUES(?,?,?)', codigo, id, factor);
  }
  // Lo que usa el escaner: coincidencia exacta por codigo de barras, SKU o alias.
  porCodigo(codigo) {
    const c = texto(codigo); if (!c) return null;
    const r = this.b.uno('SELECT producto_id id,factor FROM codigos WHERE codigo=?', c) || this.b.uno('SELECT id,1 factor FROM productos WHERE sku=?', c);
    return r ? { ...this.producto(r.id), factor: r.factor } : null;
  }
  buscarProductos({ q = '', inactivos = false, limite = 60 } = {}) {
    const partes = U.norm(q).split(' ').filter(Boolean);
    const cods = new Map();
    for (const c of this.b.todos('SELECT codigo,producto_id FROM codigos')) cods.set(c.producto_id, (cods.get(c.producto_id) || '') + ' ' + c.codigo);
    const out = [];
    for (const p of this.b.todos('SELECT p.*, v.nombre proveedor FROM productos p LEFT JOIN proveedores v ON v.id=p.proveedor_id ORDER BY p.nombre')) {
      if (!p.activo && !inactivos) continue;
      const heno = U.norm(`${p.sku} ${p.nombre} ${p.categoria} ${p.subcategoria} ${cods.get(p.id) || ''}`);
      if (partes.every((x) => heno.includes(x))) out.push({ ...p, codigos_txt: (cods.get(p.id) || '').trim() });
      if (out.length >= limite) break;
    }
    return out;
  }
  // Unico lugar que cambia stock o costo.
  _mover(u, producto_id, tipo, cantidad, costo_unit, origen, origen_id, revierte = null) {
    const p = this.buscarId('productos', producto_id, 'El producto');
    let stock = r3(p.stock + (p.es_servicio ? 0 : cantidad)), costo = p.costo;
    if (tipo === 'inicial' || tipo === 'costo') costo = r4(costo_unit);
    else if (tipo === 'entrada') costo = Nucleo.promedio(p.stock, p.costo, cantidad, costo_unit);
    const id = this.b.insertar('movimientos', { ts: this.ahora(), fecha: this.hoy(), producto_id, tipo, cantidad: r3(cantidad), costo_unit, stock_despues: stock, costo_despues: costo, origen, origen_id, revierte, usuario_id: u ? u.id : null });
    if (revierte) { costo = this._recalcularCosto(producto_id); this.b.correr('UPDATE movimientos SET costo_despues=? WHERE id=?', costo, id); }
    this.b.correr('UPDATE productos SET stock=?, costo=? WHERE id=?', stock, costo, producto_id);
    return id;
  }
  static promedio(stock, costo, entra, costoEntra) {
    // Con stock en cero o negativo no hay nada que promediar: vale el costo de lo que entra.
    if (stock <= 0) return r4(costoEntra);
    return r4((stock * costo + entra * costoEntra) / (stock + entra));
  }
  // Repite la historia del producto saltando lo anulado. Asi el costo queda como si la
  // entrada anulada nunca hubiera existido, aunque haya habido ventas u otras entradas despues.
  _recalcularCosto(producto_id) {
    const ms = this.b.todos('SELECT id,tipo,cantidad,costo_unit,revierte FROM movimientos WHERE producto_id=? ORDER BY id', producto_id);
    const fuera = new Set(); for (const m of ms) if (m.revierte) { fuera.add(m.id); fuera.add(m.revierte); }
    let stock = 0, costo = 0;
    for (const m of ms) {
      if (fuera.has(m.id)) continue;
      if (m.tipo === 'inicial' || m.tipo === 'costo') costo = m.costo_unit;
      else if (m.tipo === 'entrada') costo = Nucleo.promedio(stock, costo, m.cantidad, m.costo_unit);
      stock = r3(stock + m.cantidad);
    }
    return costo;
  }
  _revertir(u, origen, origen_id) {
    for (const m of this.b.todos("SELECT * FROM movimientos WHERE origen=? AND origen_id=? AND tipo<>'anulacion' ORDER BY id DESC", origen, origen_id)) {
      this._mover(u, m.producto_id, 'anulacion', -m.cantidad, m.costo_unit, origen, origen_id, m.id);
    }
  }
  kardex(id) {
    return this.b.todos('SELECT m.*, u.nombre usuario FROM movimientos m LEFT JOIN usuarios u ON u.id=m.usuario_id WHERE producto_id=? ORDER BY m.id DESC LIMIT 200', Number(id));
  }

  // ================= Caja =================
  // Si quedo una caja abierta de otro dia, se cierra a nuevas ventas pero queda SIN CONTAR:
  // nadie conto el efectivo, asi que no se inventa un descuadre de cero.
  _vencerCaja() {
    const c = this.b.uno("SELECT * FROM cajas WHERE estado='abierta'");
    if (c && c.fecha !== this.hoy()) {
      this.b.tx(() => {
        this.b.correr("UPDATE cajas SET estado='sin_contar', cerrada_ts=?, esperado_c=?, resumen=? WHERE id=?", this.ahora(), this.resumenCaja(c.id).esperado_c, JSON.stringify(this.resumenCaja(c.id)), c.id);
        this.anotar(null, 'caja_sin_contar', { id: c.id });
      });
      return null;
    }
    return c || null;
  }
  cajaActual() { const c = this._vencerCaja(); return c ? { ...c, resumen: this.resumenCaja(c.id) } : null; }
  _exigirCaja() { const c = this._vencerCaja(); exigir(c, 'Primero abra la caja del día', 'caja_cerrada'); return c; }
  abrirCaja(u, { inicial_c }) {
    this._vencerCaja(); inicial_c = enteroC(inicial_c, 'Monto inicial');
    exigir(!this.b.uno("SELECT 1 x FROM cajas WHERE estado='abierta'"), 'Ya hay una caja abierta');
    return this.b.tx(() => {
      const id = this.b.insertar('cajas', { fecha: this.hoy(), abierta_ts: this.ahora(), abre_id: u.id, inicial_c });
      this.anotar(u, 'caja_abierta', { id, inicial_c }); return this.cajaActual();
    });
  }
  resumenCaja(id) {
    const c = this.buscarId('cajas', id, 'La caja'), r = { inicial_c: c.inicial_c, ventas: {}, mixto_efectivo_c: 0, credito_c: 0, abonos_efectivo_c: 0, abonos: {}, salidas_efectivo_c: 0, ingresos_efectivo_c: 0, num_ventas: 0, total_ventas_c: 0 };
    for (const m of METODOS) { r.ventas[m] = 0; r.abonos[m] = 0; }
    for (const x of this.b.todos('SELECT v.metodo forma,p.metodo,SUM(p.monto_c) s FROM ventas v JOIN venta_pagos p ON p.venta_id=v.id WHERE v.caja_id=? AND v.anulada=0 GROUP BY 1,2', id)) {
      if (x.metodo === 'credito') r.credito_c += x.s;
      else if (x.forma === 'mixto' && x.metodo === 'efectivo') r.mixto_efectivo_c += x.s;
      else r.ventas[x.metodo] += x.s;
    }
    Object.assign(r, this.b.uno('SELECT COUNT(*) num_ventas, COALESCE(SUM(total_c),0) total_ventas_c FROM ventas WHERE caja_id=? AND anulada=0', id));
    for (const x of this.b.todos("SELECT a.metodo,SUM(a.monto_c) s FROM abonos a JOIN deudas d ON d.id=a.deuda_id WHERE a.caja_id=? AND a.anulado=0 AND d.tipo='credito' GROUP BY 1", id)) r.abonos[x.metodo] += x.s;
    r.abonos_efectivo_c = r.abonos.efectivo;
    for (const x of this.b.todos("SELECT signo,SUM(monto_c) s FROM salidas WHERE caja_id=? AND anulada=0 AND metodo='efectivo' GROUP BY 1", id)) r[x.signo < 0 ? 'salidas_efectivo_c' : 'ingresos_efectivo_c'] += x.s;
    r.esperado_c = r.inicial_c + r.ventas.efectivo + r.mixto_efectivo_c + r.abonos_efectivo_c + r.ingresos_efectivo_c - r.salidas_efectivo_c;
    return r;
  }
  // Sirve para la caja abierta y para una que quedo sin contar.
  cerrarCaja(u, { id, contado_c, notas, fl_numero, cufe }) {
    const c = this.buscarId('cajas', id, 'La caja');
    exigir(c.estado !== 'cerrada', 'Esa caja ya está cerrada');
    contado_c = enteroC(contado_c, 'Efectivo contado');
    return this.b.tx(() => {
      const r = this.resumenCaja(c.id), descuadre_c = contado_c - r.esperado_c;
      this.b.correr("UPDATE cajas SET estado='cerrada', cerrada_ts=?, cierra_id=?, esperado_c=?, contado_c=?, descuadre_c=?, resumen=?, notas=?, fl_numero=?, cufe=? WHERE id=?",
        c.cerrada_ts || this.ahora(), u.id, r.esperado_c, contado_c, descuadre_c, JSON.stringify(r), texto(notas), texto(fl_numero), texto(cufe), c.id);
      this.anotar(u, 'caja_cerrada', { id: c.id, esperado_c: r.esperado_c, contado_c, descuadre_c });
      return this.buscarId('cajas', c.id, 'La caja');
    });
  }
  cajas() { this._vencerCaja(); return this.b.todos('SELECT c.*,a.nombre abre,z.nombre cierra FROM cajas c LEFT JOIN usuarios a ON a.id=c.abre_id LEFT JOIN usuarios z ON z.id=c.cierra_id ORDER BY c.id DESC LIMIT 60'); }

  crearSalida(u, d) {
    const monto_c = enteroC(d.monto_c, 'Monto', { min: 1 });
    exigir(METODOS.includes(d.metodo), 'Método inválido'); exigir(CATEGORIAS_SALIDA.includes(d.categoria), 'Categoría inválida'); exigir(texto(d.descripcion), 'Falta la descripción');
    return this.b.tx(() => {
      const id = this._salida(u, { categoria: d.categoria, descripcion: texto(d.descripcion), monto_c, metodo: d.metodo, beneficiario: texto(d.beneficiario) });
      this.anotar(u, 'salida', { id, monto_c, categoria: d.categoria }); return this.buscarId('salidas', id, 'La salida');
    });
  }
  _salida(u, d) {
    const caja = d.metodo === 'efectivo' ? this._exigirCaja() : this._vencerCaja();
    if (d.metodo === 'efectivo' && (d.signo || -1) < 0) {
      const hay = this.resumenCaja(caja.id).esperado_c;
      exigir(d.monto_c <= hay, `En la caja solo debe haber $${(hay / 100).toFixed(2)}`, 'sin_efectivo');
    }
    return this.b.insertar('salidas', { ts: this.ahora(), fecha: this.hoy(), caja_id: caja ? caja.id : null, usuario_id: u.id, ...d });
  }
  anularSalida(u, { id, motivo }) {
    this.soloAdmin(u); const s = this.buscarId('salidas', id, 'La salida');
    exigir(s.origen === 'manual', 'Esta salida viene de otro registro; anule ese registro'); exigir(texto(motivo), 'Falta el motivo');
    return this.b.tx(() => { this._anularSalida(u, s, texto(motivo)); this.anotar(u, 'salida_anulada', { id: s.id, motivo }); });
  }
  _cajaAbierta(caja_id) { const c = this._vencerCaja(); return !!c && c.id === caja_id; }
  // Un dia ya cerrado no se toca: si el dinero vuelve hoy, entra a la caja de hoy.
  _anularSalida(u, s, motivo) {
    exigir(!s.anulada && !s.reversada, 'Ya está anulada');
    if (s.metodo !== 'efectivo' || this._cajaAbierta(s.caja_id)) this.b.correr('UPDATE salidas SET anulada=1 WHERE id=?', s.id);
    else {
      this.b.correr('UPDATE salidas SET reversada=1 WHERE id=?', s.id);
      this._salida(u, { signo: -s.signo, categoria: s.categoria, descripcion: `Reverso de salida ${s.id}: ${motivo}`, monto_c: s.monto_c, metodo: 'efectivo', beneficiario: s.beneficiario, origen: 'reverso', origen_id: s.id });
    }
  }
  salidas({ desde, hasta } = {}) {
    return this.b.todos('SELECT s.*,u.nombre usuario FROM salidas s LEFT JOIN usuarios u ON u.id=s.usuario_id WHERE s.fecha BETWEEN ? AND ? ORDER BY s.id DESC', desde || this.hoy(), hasta || this.hoy());
  }

  // ================= Ventas =================
  // El precio de lista va SIN ITBMS. El impuesto solo se suma si el negocio es contribuyente;
  // cada venta guarda la tasa que uso, asi cambiar de regimen no altera ventas viejas.
  cotizar(items) {
    exigir(Array.isArray(items) && items.length, 'El carrito está vacío');
    const cobra = this.cobraItbms();
    const lineas = items.map((i) => {
      const p = this.buscarId('productos', i.producto_id, 'El producto'); exigir(p.activo, `${p.nombre} está desactivado`);
      const cantidad = r3(numero(i.cantidad, `Cantidad de ${p.nombre}`, { mayorQue: 0 }));
      exigir(p.tipo_venta !== 'unidad' || Number.isInteger(cantidad) || p.unidad !== 'und', `${p.nombre} se vende por unidad entera`);
      const precio_c = p.tipo_venta === 'variable' ? enteroC(i.precio_c, `Precio de ${p.nombre}`, { min: 1 }) : this.precioVigente(p);
      const sub_c = Math.round(r4(cantidad * precio_c)), itbms = cobra ? p.itbms : 0, itbms_c = Math.round(r4(sub_c * itbms / 100));
      return { producto_id: p.id, sku: p.sku, nombre: p.nombre, cantidad, precio_c, itbms, sub_c, itbms_c, costo: p.costo };
    });
    const sub_c = lineas.reduce((a, l) => a + l.sub_c, 0), itbms_c = lineas.reduce((a, l) => a + l.itbms_c, 0);
    return { lineas, sub_c, itbms_c, total_c: sub_c + itbms_c, cobra_itbms: cobra };
  }
  vender(u, d) {
    const caja = this._exigirCaja();
    // Doble clic o reintento de red: la misma clave devuelve la misma venta, no cobra dos veces.
    if (d.clave) { const v = this.b.uno('SELECT id FROM ventas WHERE clave=?', String(d.clave)); if (v) return this.venta(v.id); }
    return this.b.tx(() => {
      const q = this.cotizar(d.items);
      if (d.total_esperado_c !== undefined) exigir(Number(d.total_esperado_c) === q.total_c, 'Los precios cambiaron. Revise el total antes de cobrar.', 'total_cambio', q);
      const pide = new Map(); for (const l of q.lineas) pide.set(l.producto_id, (pide.get(l.producto_id) || 0) + l.cantidad);
      const faltan = [];
      for (const [pid, c] of pide) { const p = this.producto(pid); if (!p.es_servicio && p.stock < c) faltan.push({ nombre: p.nombre, stock: p.stock, pide: r3(c) }); }
      exigir(!faltan.length || d.acepta_negativo, 'No hay suficiente existencia: ' + faltan.map((f) => `${f.nombre} (hay ${f.stock}, pide ${f.pide})`).join('; '), 'sin_stock', { faltan });

      const T = q.total_c, metodo = d.metodo; let pagos, recibido = 0, cambio = 0, cliente = null;
      if (d.cliente_id) cliente = this.buscarId('clientes', d.cliente_id, 'El cliente');
      if (metodo === 'credito') { exigir(cliente, 'Una venta a crédito necesita cliente'); pagos = { credito: T }; }
      else if (metodo === 'mixto') {
        pagos = {}; let digital = 0;
        for (const m of METODOS) { const v = enteroC((d.pagos || {})[m] || 0, m); if (m === 'efectivo') recibido = v; else if (v) { pagos[m] = v; digital += v; } }
        exigir(digital <= T, 'Los pagos digitales pasan del total');
        exigir(recibido + digital >= T, `Falta por cobrar $${((T - recibido - digital) / 100).toFixed(2)}`);
        if (T > digital) pagos.efectivo = T - digital;
        cambio = recibido - (T - digital);
      } else if (metodo === 'efectivo') {
        recibido = d.recibido_c === undefined || d.recibido_c === '' ? T : enteroC(d.recibido_c, 'Efectivo recibido');
        exigir(recibido >= T, 'El efectivo recibido es menor que el total'); cambio = recibido - T; pagos = { efectivo: T };
      } else { exigir(METODOS.includes(metodo), 'Método de pago inválido'); pagos = { [metodo]: T }; }

      const id = this.b.insertar('ventas', { ts: this.ahora(), fecha: this.hoy(), caja_id: caja.id, usuario_id: u.id, cliente_id: cliente ? cliente.id : null, metodo, sub_c: q.sub_c, itbms_c: q.itbms_c, total_c: T, recibido_c: recibido, cambio_c: cambio, referencia: texto(d.referencia), notas: texto(d.notas), clave: d.clave ? String(d.clave) : null, cobra_itbms: q.cobra_itbms ? 1 : 0 });
      for (const l of q.lineas) { this.b.insertar('venta_items', { venta_id: id, ...l }); this._mover(u, l.producto_id, 'venta', -l.cantidad, l.costo, 'venta', id); }
      for (const [m, v] of Object.entries(pagos)) this.b.insertar('venta_pagos', { venta_id: id, metodo: m, monto_c: v });
      if (metodo === 'credito') {
        const vence = d.vence ? U.fechaValida(d.vence, 'Vencimiento') : U.sumarDias(this.hoy(), Number(this.b.config('dias_credito_cliente', '30')));
        this.b.insertar('deudas', { tipo: 'credito', fecha: this.hoy(), vence, venta_id: id, cliente_id: cliente.id, concepto: 'Venta ' + id, total_c: T, usuario_id: u.id });
      }
      this.anotar(u, 'venta', { id, total_c: T, metodo, sobreventa: faltan.length > 0 });
      return this.venta(id);
    });
  }
  venta(id) {
    const v = this.b.uno('SELECT v.*,u.nombre cajero,c.nombre cliente,c.cedula FROM ventas v LEFT JOIN usuarios u ON u.id=v.usuario_id LEFT JOIN clientes c ON c.id=v.cliente_id WHERE v.id=?', Number(id) || 0);
    exigir(v, 'La venta no existe', 'no_existe');
    v.items = this.b.todos('SELECT * FROM venta_items WHERE venta_id=?', v.id); v.pagos = this.b.todos('SELECT metodo,monto_c FROM venta_pagos WHERE venta_id=?', v.id);
    return v;
  }
  ventas({ desde, hasta } = {}) {
    return this.b.todos('SELECT v.id,v.ts,v.fecha,v.metodo,v.total_c,v.anulada,u.nombre cajero,c.nombre cliente FROM ventas v LEFT JOIN usuarios u ON u.id=v.usuario_id LEFT JOIN clientes c ON c.id=v.cliente_id WHERE v.fecha BETWEEN ? AND ? ORDER BY v.id DESC', desde || this.hoy(), hasta || this.hoy());
  }
  anularVenta(u, { id, motivo }) {
    this.soloAdmin(u); const v = this.venta(id); exigir(!v.anulada, 'La venta ya está anulada'); exigir(texto(motivo), 'Falta el motivo');
    return this.b.tx(() => {
      const deuda = this.b.uno('SELECT * FROM deudas WHERE venta_id=? AND anulada=0', v.id);
      if (deuda) { exigir(deuda.pagado_c === 0, 'El cliente ya abonó a este crédito. Anule primero los abonos.', 'tiene_abonos'); this.b.correr('UPDATE deudas SET anulada=1 WHERE id=?', deuda.id); }
      const ef = (v.pagos.find((p) => p.metodo === 'efectivo') || {}).monto_c || 0;
      const mismaCaja = this._cajaAbierta(v.caja_id);
      // La venta queda anulada en su dia. Si esa caja ya cerro, el efectivo que se devuelve sale de la caja de hoy.
      if (ef && !mismaCaja) this._salida(u, { categoria: 'Otros', descripcion: `Devolución por anular venta ${v.id}: ${texto(motivo)}`, monto_c: ef, metodo: 'efectivo', beneficiario: v.cliente || '', origen: 'venta', origen_id: v.id });
      this.b.correr('UPDATE ventas SET anulada=1, motivo_anulacion=? WHERE id=?', texto(motivo), v.id);
      this._revertir(u, 'venta', v.id); this.anotar(u, 'venta_anulada', { id: v.id, motivo: texto(motivo) });
      return this.venta(v.id);
    });
  }

  // ================= Deudas (creditos y cuentas por pagar) =================
  deudas({ tipo, todas = false }) {
    return this.b.todos(`SELECT d.*, d.total_c-d.pagado_c saldo_c, c.nombre cliente, c.cedula, c.telefono, p.nombre proveedor, e.factura, u.nombre usuario
      FROM deudas d LEFT JOIN clientes c ON c.id=d.cliente_id LEFT JOIN proveedores p ON p.id=d.proveedor_id LEFT JOIN entradas e ON e.id=d.entrada_id LEFT JOIN usuarios u ON u.id=d.usuario_id
      WHERE d.tipo=? AND d.anulada=0 ${todas ? '' : 'AND d.total_c>d.pagado_c'} ORDER BY d.vence`, tipo);
  }
  abonos(deuda_id) { return this.b.todos('SELECT a.*,u.nombre usuario FROM abonos a LEFT JOIN usuarios u ON u.id=a.usuario_id WHERE deuda_id=? ORDER BY a.id', Number(deuda_id)); }
  abonar(u, d) {
    const de = this.buscarId('deudas', d.deuda_id, 'La deuda'), monto_c = enteroC(d.monto_c, 'Monto', { min: 1 });
    exigir(!de.anulada, 'La deuda está anulada'); exigir(METODOS.includes(d.metodo), 'Método inválido');
    exigir(monto_c <= de.total_c - de.pagado_c, `El saldo es $${((de.total_c - de.pagado_c) / 100).toFixed(2)}`);
    return this.b.tx(() => {
      const caja = d.metodo === 'efectivo' ? this._exigirCaja() : this._vencerCaja();
      const id = this.b.insertar('abonos', { ts: this.ahora(), fecha: this.hoy(), deuda_id: de.id, caja_id: caja ? caja.id : null, metodo: d.metodo, monto_c, usuario_id: u.id, notas: texto(d.notas) });
      if (de.tipo === 'cxp') {
        const p = this.buscarId('proveedores', de.proveedor_id, 'El proveedor');
        this._salida(u, { categoria: 'Pago a proveedor', descripcion: `Abono a ${p.nombre}${de.concepto ? ' - ' + de.concepto : ''}`, monto_c, metodo: d.metodo, beneficiario: p.nombre, origen: 'abono', origen_id: id });
      }
      this.b.correr('UPDATE deudas SET pagado_c=pagado_c+? WHERE id=?', monto_c, de.id);
      this.anotar(u, 'abono', { id, deuda_id: de.id, tipo: de.tipo, monto_c }); return { id, saldo_c: de.total_c - de.pagado_c - monto_c };
    });
  }
  anularAbono(u, { id, motivo }) {
    this.soloAdmin(u); const a = this.buscarId('abonos', id, 'El abono'); exigir(!a.anulado, 'Ya está anulado'); exigir(texto(motivo), 'Falta el motivo');
    return this.b.tx(() => {
      const de = this.buscarId('deudas', a.deuda_id, 'La deuda');
      if (de.tipo === 'cxp') this._anularSalida(u, this.b.uno("SELECT * FROM salidas WHERE origen='abono' AND origen_id=?", a.id), texto(motivo));
      else if (a.metodo === 'efectivo' && !this._cajaAbierta(a.caja_id)) this._salida(u, { categoria: 'Otros', descripcion: `Devolución de abono ${a.id}: ${texto(motivo)}`, monto_c: a.monto_c, metodo: 'efectivo', origen: 'reverso', origen_id: a.id });
      this.b.correr('UPDATE abonos SET anulado=1 WHERE id=?', a.id); this.b.correr('UPDATE deudas SET pagado_c=pagado_c-? WHERE id=?', a.monto_c, de.id);
      this.anotar(u, 'abono_anulado', { id: a.id, motivo: texto(motivo) });
    });
  }

  // ================= Compras =================
  // Calcula sin guardar: la pantalla de confirmacion muestra exactamente lo que se va a registrar.
  previsualizarEntrada(d) {
    const tipo = d.tipo === 'solo_factura' ? 'solo_factura' : 'mercancia';
    const items = (d.items || []).map((i, n) => {
      const p = this.buscarId('productos', i.producto_id, `Línea ${n + 1}: el producto`); exigir(!p.es_servicio, `${p.nombre} es un servicio`);
      const bultos = r3(numero(i.bultos, `Línea ${n + 1}: cantidad`)), factor = numero(i.factor || 1, `Línea ${n + 1}: unidades por bulto`, { mayorQue: 0 });
      const costo_bulto = numero(i.costo_bulto, `Línea ${n + 1}: costo`);
      return { producto_id: p.id, sku: p.sku, nombre: p.nombre, descripcion: texto(i.descripcion), bultos, factor, cantidad: r3(bultos * factor), costo_unit: r4(costo_bulto / factor), importe_c: centavos(bultos * costo_bulto), itbms: i.itbms === undefined ? p.itbms : Number(i.itbms), costo_antes: p.costo, stock_antes: p.stock, precio_c: this.precioVigente(p), venta_exenta: p.itbms === 0 };
    });
    exigir(tipo === 'solo_factura' || items.some((i) => i.cantidad > 0), 'La entrada no tiene productos');
    exigir(tipo === 'mercancia' || !items.length, 'Una entrada de solo factura no lleva productos');
    const calc_sub = items.reduce((a, i) => a + i.importe_c, 0), calc_itbms = items.reduce((a, i) => a + Math.round(i.importe_c * i.itbms / 100), 0);
    const sub_c = d.sub_c === undefined ? calc_sub : enteroC(d.sub_c, 'Subtotal'), itbms_c = d.itbms_c === undefined ? calc_itbms : enteroC(d.itbms_c, 'ITBMS');
    const total_c = d.total_c === undefined ? sub_c + itbms_c : enteroC(d.total_c, 'Total', { min: 1 });
    // El ITBMS pagado al proveedor solo se recupera si el negocio es contribuyente y el producto
    // se vende gravado. En los demas casos es plata que se fue: forma parte del costo.
    const cobra = this.cobraItbms();
    for (const i of items) if (!cobra || i.venta_exenta) i.costo_unit = r4(i.costo_unit * (1 + i.itbms / 100));
    for (const i of items) { i.costo_despues = Nucleo.promedio(i.stock_antes, i.costo_antes, i.cantidad, i.costo_unit); i.margen = i.precio_c ? r3(1 - i.costo_despues * 100 / i.precio_c) : null; }
    return { tipo, items, sub_c, itbms_c, total_c, num_items: items.length, unidades: r3(items.reduce((a, i) => a + i.cantidad, 0)) };
  }
  crearEntrada(u, d) {
    return this.b.tx(() => {
      const pv = this.previsualizarEntrada(d), prov = this.buscarId('proveedores', d.proveedor_id, 'El proveedor');
      const factura = texto(d.factura), cufe = texto(d.cufe) || null;
      exigir(!cufe || !this.b.uno('SELECT 1 x FROM entradas WHERE cufe=? AND anulada=0', cufe), 'Esta factura (CUFE) ya fue registrada', 'duplicada');
      if (factura && !d.acepta_duplicada) exigir(!this.b.uno('SELECT 1 x FROM entradas WHERE proveedor_id=? AND factura=? COLLATE NOCASE AND anulada=0', prov.id, factura), `Ya hay una entrada de ${prov.nombre} con la factura ${factura}`, 'factura_repetida');
      const pagado_c = enteroC(d.pagado_c || 0, 'Pago inicial'); exigir(pagado_c <= pv.total_c, 'El pago pasa del total');
      exigir(!pagado_c || METODOS.includes(d.metodo_pago), 'Falta el método de pago');
      const fecha_factura = d.fecha_factura ? U.fechaValida(d.fecha_factura, 'Fecha de factura') : this.hoy();
      const id = this.b.insertar('entradas', { ts: this.ahora(), fecha: this.hoy(), fecha_factura, proveedor_id: prov.id, factura, cufe, tipo: pv.tipo, sub_c: pv.sub_c, itbms_c: pv.itbms_c, total_c: pv.total_c, pagado_c, metodo_pago: pagado_c ? d.metodo_pago : '', usuario_id: u.id, notas: texto(d.notas) });
      for (const i of pv.items) {
        this.b.insertar('entrada_items', { entrada_id: id, producto_id: i.producto_id, descripcion: i.descripcion, bultos: i.bultos, factor: i.factor, cantidad: i.cantidad, costo_unit: i.costo_unit });
        if (i.cantidad > 0) this._mover(u, i.producto_id, 'entrada', i.cantidad, i.costo_unit, 'entrada', id);
      }
      const concepto = factura ? 'Factura ' + factura : 'Entrada ' + id;
      if (pagado_c) this._salida(u, { categoria: 'Pago a proveedor', descripcion: `${prov.nombre} - ${concepto}`, monto_c: pagado_c, metodo: d.metodo_pago, beneficiario: prov.nombre, origen: 'entrada', origen_id: id });
      if (pv.total_c > pagado_c) {
        const vence = d.vence ? U.fechaValida(d.vence, 'Vencimiento') : U.sumarDias(fecha_factura, prov.dias_credito);
        this.b.insertar('deudas', { tipo: 'cxp', fecha: fecha_factura, vence, entrada_id: id, proveedor_id: prov.id, concepto, total_c: pv.total_c - pagado_c, usuario_id: u.id });
      }
      this.anotar(u, 'entrada', { id, proveedor: prov.nombre, factura, total_c: pv.total_c });
      return this.entrada(id);
    });
  }
  entrada(id) {
    const e = this.b.uno('SELECT e.*,p.nombre proveedor,u.nombre usuario FROM entradas e JOIN proveedores p ON p.id=e.proveedor_id LEFT JOIN usuarios u ON u.id=e.usuario_id WHERE e.id=?', Number(id) || 0);
    exigir(e, 'La entrada no existe', 'no_existe');
    e.items = this.b.todos('SELECT i.*,p.sku,p.nombre FROM entrada_items i JOIN productos p ON p.id=i.producto_id WHERE entrada_id=?', e.id); return e;
  }
  entradas() { return this.b.todos('SELECT e.*,p.nombre proveedor FROM entradas e JOIN proveedores p ON p.id=e.proveedor_id ORDER BY e.id DESC LIMIT 200'); }
  anularEntrada(u, { id, motivo }) {
    this.soloAdmin(u); const e = this.entrada(id); exigir(!e.anulada, 'La entrada ya está anulada'); exigir(texto(motivo), 'Falta el motivo');
    return this.b.tx(() => {
      const de = this.b.uno('SELECT * FROM deudas WHERE entrada_id=? AND anulada=0', e.id);
      if (de) { exigir(de.pagado_c === 0, 'Ya se abonó a esta factura. Anule primero los abonos.', 'tiene_abonos'); this.b.correr('UPDATE deudas SET anulada=1 WHERE id=?', de.id); }
      const s = this.b.uno("SELECT * FROM salidas WHERE origen='entrada' AND origen_id=?", e.id); if (s) this._anularSalida(u, s, texto(motivo));
      this.b.correr('UPDATE entradas SET anulada=1, motivo_anulacion=? WHERE id=?', texto(motivo), e.id);
      this._revertir(u, 'entrada', e.id);
      this.b.correr("UPDATE bandeja SET estado='pendiente', entrada_id=NULL WHERE entrada_id=?", e.id);
      this.anotar(u, 'entrada_anulada', { id: e.id, motivo: texto(motivo) }); return this.entrada(e.id);
    });
  }

  // ================= Ajustes =================
  ajustar(u, { producto_id, tipo, nueva, motivo }) {
    this.soloAdmin(u); const p = this.buscarId('productos', producto_id, 'El producto');
    exigir(TIPOS_AJUSTE.includes(tipo), 'Tipo de ajuste inválido'); exigir(texto(motivo), 'Falta el motivo'); exigir(!p.es_servicio, 'Un servicio no lleva existencias');
    nueva = r3(numero(nueva, 'Cantidad nueva')); exigir(nueva !== p.stock, 'La cantidad nueva es igual a la actual');
    return this.b.tx(() => {
      const id = this.b.insertar('ajustes', { ts: this.ahora(), fecha: this.hoy(), producto_id: p.id, tipo, antes: p.stock, despues: nueva, costo: p.costo, motivo: texto(motivo), usuario_id: u.id });
      this._mover(u, p.id, 'ajuste', r3(nueva - p.stock), p.costo, 'ajuste', id); this.anotar(u, 'ajuste', { id, sku: p.sku, antes: p.stock, despues: nueva, tipo });
      return this.buscarId('ajustes', id, 'El ajuste');
    });
  }
  anularAjuste(u, { id, motivo }) {
    this.soloAdmin(u); const a = this.buscarId('ajustes', id, 'El ajuste'); exigir(!a.anulado, 'Ya está anulado'); exigir(texto(motivo), 'Falta el motivo');
    return this.b.tx(() => { this.b.correr('UPDATE ajustes SET anulado=1 WHERE id=?', a.id); this._revertir(u, 'ajuste', a.id); this.anotar(u, 'ajuste_anulado', { id: a.id, motivo: texto(motivo) }); });
  }
  ajustes() { return this.b.todos('SELECT a.*,p.sku,p.nombre,u.nombre usuario FROM ajustes a JOIN productos p ON p.id=a.producto_id LEFT JOIN usuarios u ON u.id=a.usuario_id ORDER BY a.id DESC LIMIT 200'); }

  // ================= ITBMS =================
  // Codigo Fiscal, art. 1057-V, par. 9, y Decreto Ejecutivo 84 de 2005, arts. 5, 6 y 8.
  cobraItbms() { return this.b.config('contribuyente_itbms', '0') === '1'; }
  regimenItbms() {
    const anio = this.hoy().slice(0, 4), LIMITE = 3600000, num = (k) => Number(this.b.config(k, '0')) || 0;
    const venta = (a) => this.b.uno("SELECT COALESCE(SUM(sub_c),0) c FROM ventas WHERE anulada=0 AND substr(fecha,1,4)=?", String(a)).c;
    const mes = Number(this.hoy().slice(5, 7)), alquiler = num('otros_ingresos_mes_c'), fuera = num('ingresos_fuera_' + anio);
    const ventas_c = venta(anio), otros_c = alquiler * mes, anio_c = ventas_c + otros_c + fuera;
    // Proyeccion simple: dias corridos del año. Lo de fuera del POS y los alquileres ya vienen por mes.
    const dia = Math.round((Date.parse(this.hoy()) - Date.parse(anio + '-01-01')) / 864e5) + 1, dias = Number(anio) % 4 ? 365 : 366;
    const primera = this.b.uno('SELECT MIN(fecha) f FROM ventas WHERE anulada=0').f, desde = primera && primera.slice(0, 4) === anio && !fuera ? Math.round((Date.parse(primera) - Date.parse(anio + '-01-01')) / 864e5) : 0;
    const proyeccion_c = Math.round((ventas_c + fuera) + (ventas_c + fuera) / Math.max(1, dia - desde) * (dias - dia) + alquiler * 12);
    const contribuyente = this.cobraItbms(), pct = Math.round(anio_c / LIMITE * 100);
    let nivel = 'ok', mensaje = '';
    if (!contribuyente && anio_c > LIMITE) { nivel = 'alto'; mensaje = 'Ya pasó de $36,000 este año. La norma dice que debe empezar a tributar ITBMS: llame al contador hoy y no active el cobro sin inscribirse.'; }
    else if (!contribuyente && (pct >= 80 || (proyeccion_c > LIMITE && dia - desde >= 30))) { nivel = 'medio'; mensaje = pct >= 80 ? `Va por el ${pct}% del límite de $36,000. Hable con el contador antes de pasarlo.` : 'A este ritmo pasaría de $36,000 este año. Vaya hablando con el contador.'; }
    return { contribuyente, anio, limite_c: LIMITE, ventas_c, otros_c, fuera_c: fuera, anio_c, proyeccion_c, pct, nivel, mensaje, alquiler_c: alquiler, desde: this.b.config('regimen_desde'), confirmado: this.b.config('regimen_confirmado', '0') === '1' };
  }
  cambiarRegimen(u, d) {
    this.soloAdmin(u);
    return this.b.tx(() => {
      const antes = this.cobraItbms(), ahora = d.contribuyente === undefined ? antes : !!d.contribuyente;
      if (antes !== ahora) { exigir(d.confirmo === true, 'Falta confirmar el cambio'); this.b.ponerConfig('regimen_desde', this.hoy()); }
      this.b.ponerConfig('contribuyente_itbms', ahora ? 1 : 0); this.b.ponerConfig('regimen_confirmado', 1);
      if (d.otros_ingresos_mes_c !== undefined) this.b.ponerConfig('otros_ingresos_mes_c', enteroC(d.otros_ingresos_mes_c, 'Alquileres por mes'));
      if (d.ingresos_fuera_c !== undefined) this.b.ponerConfig('ingresos_fuera_' + this.hoy().slice(0, 4), enteroC(d.ingresos_fuera_c, 'Ventas fuera del POS'));
      this.anotar(u, 'regimen_itbms', { antes, ahora, ...d }); return this.regimenItbms();
    });
  }
  // Borrador para el contador. No es la declaracion: el Form. 430 tiene casos que el POS no conoce.
  resumenItbms({ mes }) {
    exigir(/^\d{4}-(0[1-9]|1[0-2])$/.test(texto(mes)), 'Mes inválido');
    const ventas = this.b.todos('SELECT i.itbms tasa, SUM(i.sub_c) base_c, SUM(i.itbms_c) itbms_c FROM venta_items i JOIN ventas v ON v.id=i.venta_id WHERE v.anulada=0 AND substr(v.fecha,1,7)=? GROUP BY 1 ORDER BY 1', mes);
    const compras = this.b.uno('SELECT COUNT(*) n, COALESCE(SUM(sub_c),0) base_c, COALESCE(SUM(itbms_c),0) itbms_c FROM entradas WHERE anulada=0 AND substr(fecha_factura,1,7)=?', mes);
    return { mes, contribuyente: this.cobraItbms(), ventas, debito_c: ventas.reduce((a, v) => a + v.itbms_c, 0), compras };
  }

  // ================= Resumen =================
  tablero() {
    const hoy = this.hoy(), mes = hoy.slice(0, 7), s = (sql, ...p) => this.b.uno(sql, ...p);
    return {
      itbms: this.regimenItbms(),
      hoy: s('SELECT COUNT(*) n, COALESCE(SUM(total_c),0) c FROM ventas WHERE fecha=? AND anulada=0', hoy),
      mes: s("SELECT COUNT(*) n, COALESCE(SUM(sub_c),0) c FROM ventas WHERE substr(fecha,1,7)=? AND anulada=0", mes),
      utilidad_mes_c: s("SELECT COALESCE(SUM(i.sub_c-i.costo*i.cantidad*100),0) c FROM venta_items i JOIN ventas v ON v.id=i.venta_id WHERE substr(v.fecha,1,7)=? AND v.anulada=0", mes).c,
      cobrar: s("SELECT COUNT(*) n, COALESCE(SUM(total_c-pagado_c),0) c, COALESCE(SUM(CASE WHEN vence<? THEN total_c-pagado_c END),0) vencido_c FROM deudas WHERE tipo='credito' AND anulada=0 AND total_c>pagado_c", hoy),
      pagar: s("SELECT COUNT(*) n, COALESCE(SUM(total_c-pagado_c),0) c, COALESCE(SUM(CASE WHEN vence<? THEN total_c-pagado_c END),0) vencido_c FROM deudas WHERE tipo='cxp' AND anulada=0 AND total_c>pagado_c", hoy),
      inventario_c: Math.round(s('SELECT COALESCE(SUM(MAX(stock,0)*costo),0)*100 c FROM productos WHERE activo=1').c),
      bajos: this.b.todos('SELECT id,sku,nombre,stock,stock_minimo FROM productos WHERE activo=1 AND es_servicio=0 AND (stock<0 OR (stock_minimo>0 AND stock<=stock_minimo)) ORDER BY stock-stock_minimo LIMIT 30'),
      por_vencer: this.b.todos('SELECT id,sku,nombre,stock,vencimiento FROM productos WHERE activo=1 AND stock>0 AND vencimiento IS NOT NULL AND vencimiento<=? ORDER BY vencimiento LIMIT 30', U.sumarDias(hoy, 30)),
      sin_contar: this.b.todos("SELECT id,fecha,esperado_c FROM cajas WHERE estado='sin_contar'"),
      facturas_pendientes: s("SELECT COUNT(*) n FROM bandeja WHERE estado='pendiente'").n,
      ultimo_respaldo: (this.b.listarRespaldos()[0] || {}).ts || null,
    };
  }
  auditoria() { return this.b.todos('SELECT a.*,u.nombre usuario FROM auditoria a LEFT JOIN usuarios u ON u.id=a.usuario_id ORDER BY a.id DESC LIMIT 300'); }
}
module.exports = { Nucleo, METODOS, CATEGORIAS_SALIDA, TIPOS_AJUSTE, UNIDADES, CATEGORIAS };
