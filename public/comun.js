'use strict';
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = (c) => (c < 0 ? '-' : '') + '$' + (Math.abs(c || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const aC = (v) => Math.round(Number((Number(v || 0) * 100).toFixed(6))), deC = (c) => (c === null || c === undefined ? '' : (c / 100).toFixed(2));
const MES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const fch = (f) => (f ? `${MES[+f.slice(5, 7) - 1]} ${+f.slice(8, 10)}, ${f.slice(0, 4)}` : ''), hora = (ts) => new Date(ts - 18e6).toISOString().slice(11, 16), fts = (ts) => fch(new Date(ts - 18e6).toISOString()) + ' ' + hora(ts);
const mem = { get: () => { try { return sessionStorage.getItem('cgv') || ''; } catch { return ''; } }, set: (v) => { try { sessionStorage.setItem('cgv', v); } catch { /* sin almacenamiento */ } } };
let token = mem.get(), alSalir = () => {};
async function pedir(url, op = {}) {
  let r; try { r = await fetch(url, { ...op, headers: { 'x-sesion': token, ...(op.headers || {}) } }); } catch { throw new Error('No hay conexión con la computadora del local'); }
  if (r.ok) return r;
  const j = await r.json().catch(() => ({ error: 'Error ' + r.status })); if (j.codigo === 'sesion') alSalir();
  throw Object.assign(new Error(j.error), j);
}
const api = async (q, d = {}) => (await pedir('/api/' + q, { method: 'POST', body: JSON.stringify(d) })).json();
const subir = async (q, f) => (await pedir('/subir/' + q, { method: 'POST', body: f })).json();
let tt; function toast(m) { let t = $('#toast'); if (!t) { t = document.createElement('div'); t.id = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); } t.textContent = m; t.hidden = false; clearTimeout(tt); tt = setTimeout(() => { t.hidden = true; }, 4000); }

// Pantalla de PIN, igual en PC y telefono. Llama a listo(usuario) al entrar.
async function entrada(raiz, listo) {
  alSalir = () => { if (token) { token = ''; mem.set(''); } entrada(raiz, listo); };
  if (token) { try { const y = await api('yo'); if (y.usuario.debe_cambiar) return cambiar(y.usuario); return listo(y); } catch (e) { if (!token) return; } }
  const e = await api('estado');
  const form = (t, cuerpo, boton, fn) => {
    raiz.innerHTML = `<form class="centro card"><h1>${t}</h1>${cuerpo}<p class="err" role="alert"></p><button class="b p g">${boton}</button></form>`;
    $('form', raiz).onsubmit = async (ev) => { ev.preventDefault(); try { await fn(Object.fromEntries(new FormData(ev.target))); } catch (x) { $('.err', raiz).textContent = x.message; } }; const i = $('input', raiz); if (i) i.focus();
  };
  const pin = (n, t) => `<p><label>${t}<input name="${n}" type="password" inputmode="numeric" autocomplete="off" required></label></p>`;
  const entro = async (r) => { token = r.token; mem.set(token); if (r.usuario.debe_cambiar) return cambiar(r.usuario); listo(await api('yo')); };
  function cambiar() { form('Cree su PIN', '<p class="mut">Le dieron un PIN temporal. Escoja uno que solo usted sepa, de 4 a 8 números.</p>' + pin('actual', 'PIN temporal') + pin('nuevo', 'PIN nuevo') + pin('rep', 'Repita el nuevo'), 'Guardar', async (d) => { if (d.nuevo !== d.rep) throw new Error('Los PIN no son iguales'); await api('cambiarPin', d); listo(await api('yo')); }); }
  if (e.inicio) {
    if (!e.local) { raiz.innerHTML = '<div class="centro card"><h1>CGV POS</h1><p>Primero configure el administrador en la computadora del local.</p></div>'; return; }
    return form('Bienvenido a CGV POS 11', '<p class="mut">Primer uso: cree el administrador. No hay PIN de fábrica.</p><p><label>Su nombre<input name="nombre" required></label></p>' + pin('pin', 'PIN (4 a 8 números)') + pin('rep', 'Repita el PIN'), 'Empezar', async (d) => { if (d.pin !== d.rep) throw new Error('Los PIN no son iguales'); await entro(await api('iniciar', d)); });
  }
  form('CGV POS', `<p><label>Usuario<select name="id">${e.usuarios.map((u) => `<option value="${u.id}">${esc(u.nombre)}</option>`).join('')}</select></label></p>` + pin('pin', 'PIN'), 'Entrar', async (d) => entro(await api('entrar', d)));
}
