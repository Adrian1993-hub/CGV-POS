'use strict';
// Lee fotos y PDF escaneados en esta misma PC, sin internet (Tesseract). Es una ayuda para no
// escribir todo a mano, no una fuente exacta: siempre avisa y una persona revisa cada linea.
const path = require('path');
const { exigir, texto } = require('../core/util');
const { leerTabla, unir } = require('./tabla');

const MAX = 2600;
let motor = null, reloj = null, cola = Promise.resolve();
function obtenerMotor() {
  clearTimeout(reloj);
  if (!motor) motor = (async () => {
    const { createWorker, PSM } = require('tesseract.js'), raiz = path.dirname(require.resolve('@tesseract.js-data/spa/package.json'));
    const w = await createWorker('spa', 1, { langPath: path.join(raiz, '4.0.0_best_int'), gzip: true, cacheMethod: 'none', errorHandler: () => {} });
    await w.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK, preserve_interword_spaces: '1', user_defined_dpi: '300' });
    return w;
  })().catch((e) => { motor = null; throw e; });
  return motor;
}
// Suelta la memoria si pasan 3 minutos sin fotos (la PC tiene 8 GB).
function soltarLuego() { clearTimeout(reloj); reloj = setTimeout(apagar, 180e3); reloj.unref(); }
async function apagar() { clearTimeout(reloj); const m = motor; motor = null; if (m) { try { await (await m).terminate(); } catch { /* ya cerro */ } } }

async function lienzo(buffer, mime) {
  const { createCanvas, loadImage } = require('@napi-rs/canvas');
  if (mime === 'application/pdf') {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs'), tarea = pdfjs.getDocument({ data: new Uint8Array(buffer), verbosity: 0 }), hojas = [];
    try {
      const doc = await tarea.promise;
      for (let n = 1; n <= Math.min(doc.numPages, 5); n++) { const p = await doc.getPage(n), v = p.getViewport({ scale: 1 }), vp = p.getViewport({ scale: MAX / Math.max(v.width, v.height) }), c = createCanvas(Math.round(vp.width), Math.round(vp.height)); await p.render({ canvas: c, canvasContext: c.getContext('2d'), viewport: vp }).promise; hojas.push(c); }
    } finally { await tarea.destroy(); }
    return hojas;
  }
  let im; try { im = await loadImage(buffer); } catch { exigir(false, 'No se pudo abrir la imagen'); }
  const k = Math.min(2, MAX / Math.max(im.width, im.height)), c = createCanvas(Math.round(im.width * k), Math.round(im.height * k)); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); return [c];
}
// Quita sombras: compara cada punto con el brillo del papel a su alrededor, no con uno fijo.
function limpiar(c) {
  const x = c.getContext('2d'), im = x.getImageData(0, 0, c.width, c.height), d = im.data, W = c.width, H = c.height, B = 24, bw = Math.ceil(W / B), bh = Math.ceil(H / B), papel = new Float32Array(bw * bh), g = new Uint8Array(W * H);
  for (let i = 0; i < g.length; i++) g[i] = (d[i * 4] * 3 + d[i * 4 + 1] * 6 + d[i * 4 + 2]) / 10;
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) { const h = new Uint16Array(256); let n = 0; for (let y = by * B; y < Math.min(H, by * B + B); y++) for (let q = bx * B; q < Math.min(W, bx * B + B); q++) { h[g[y * W + q]]++; n++; } let s = 0, v = 255; while (v > 0 && (s += h[v]) < n * 0.2) v--; papel[by * bw + bx] = v; }
  const en = (bx, by) => papel[Math.max(0, Math.min(bh - 1, by)) * bw + Math.max(0, Math.min(bw - 1, bx))];
  for (let y = 0; y < H; y++) { const fy = y / B - 0.5, y0 = Math.floor(fy), ty = fy - y0; for (let q = 0; q < W; q++) {
    const fx = q / B - 0.5, x0 = Math.floor(fx), tx = fx - x0, p = (en(x0, y0) * (1 - tx) + en(x0 + 1, y0) * tx) * (1 - ty) + (en(x0, y0 + 1) * (1 - tx) + en(x0 + 1, y0 + 1) * tx) * ty;
    const v = Math.max(0, Math.min(255, (g[y * W + q] / Math.max(40, p) - 0.35) / 0.55 * 255)), i = (y * W + q) * 4; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
  } }
  x.putImageData(im, 0, 0); return c;
}
function renglones(palabras, angulo) {
  // Se endereza con el angulo que midio el motor; si no, las columnas caen en renglones distintos.
  const cs = Math.cos(angulo), sn = Math.sin(angulo), it = palabras.map((p) => { const mx = (p.bbox.x0 + p.bbox.x1) / 2, my = (p.bbox.y0 + p.bbox.y1) / 2, w = p.bbox.x1 - p.bbox.x0, h = p.bbox.y1 - p.bbox.y0; return { t: texto(p.text).replace(/^[|[\](){}_—-]+|[|[\](){}_—]+$/g, ''), conf: p.confidence, x: mx * cs + my * sn - w / 2, y: -(my * cs - mx * sn), w, h }; }).filter((i) => i.t);
  if (!it.length) return []; const alto = it.map((i) => i.h).sort((a, b) => a - b)[it.length >> 1]; for (const i of it) i.h = alto;
  it.sort((a, b) => b.y - a.y); const out = []; let f = null;
  for (const i of it) { if (!f || Math.abs(f.y - i.y) > alto * 0.6) { f = { y: i.y, c: [] }; out.push(f); } f.c.push(i); f.y = f.c.reduce((a, q) => a + q.y, 0) / f.c.length; }
  return unir(out);
}
async function leerAhora(buffer, mime) {
  const hojas = await lienzo(buffer, mime), w = await obtenerMotor(), filas = []; let conf = 0;
  try {
    for (const h of hojas) {
      const { data } = await w.recognize(limpiar(h).toBuffer('image/png'), {}, { text: true, blocks: true }), ps = [], ang = [];
      for (const b of data.blocks || []) for (const p of b.paragraphs) for (const l of p.lines) { const k = l.baseline; if (k && k.x1 - k.x0 > h.width * 0.2) ang.push(Math.atan2(k.y1 - k.y0, k.x1 - k.x0)); for (const q of l.words) if (q.confidence > 20) ps.push(q); }
      ang.sort((a, b) => a - b); filas.push(...renglones(ps, ang.length ? ang[ang.length >> 1] : 0)); conf += data.confidence / hojas.length;
    }
  } finally { soltarLuego(); }
  const d = leerTabla(filas, 'foto'); d.confianza = Math.round(conf);
  d.avisos.unshift(d.lineas.length ? `Leído de una foto (confianza ${d.confianza}%). Compare cada línea con la imagen: puede haber números mal leídos.` : 'La foto no se pudo leer bien. Escriba las líneas viendo la imagen, tome otra más clara o consiga el XML.');
  return d;
}
// De una en una: dos lecturas a la vez trabarian la PC mientras se vende.
function leerFoto(buffer, mime) { const r = cola.then(() => leerAhora(buffer, mime)); cola = r.catch(() => {}); return r; }
module.exports = { leerFoto, apagar };
