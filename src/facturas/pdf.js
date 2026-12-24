'use strict';
// Lee PDF digitales (con texto). Un PDF escaneado no tiene texto: ese se lee como foto.
const { exigir, texto } = require('../core/util');
const { leerTabla, unir, aNum } = require('./tabla');

async function renglones(buffer) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const tarea = pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: false, verbosity: 0 });
  let doc; try { doc = await tarea.promise; } catch { exigir(false, 'No se pudo abrir el PDF (dañado o con contraseña)'); }
  const out = [];
  try {
    for (let n = 1; n <= Math.min(doc.numPages, 15); n++) {
      const items = (await (await doc.getPage(n)).getTextContent()).items.filter((i) => texto(i.str)).map((i) => ({ t: texto(i.str), x: i.transform[4], y: i.transform[5], w: i.width, h: Math.abs(i.transform[3]) || 8 }));
      items.sort((a, b) => b.y - a.y || a.x - b.x);
      let fila = null;
      for (const i of items) { if (!fila || Math.abs(fila.y - i.y) > Math.max(2, i.h * 0.45)) { fila = { y: i.y, c: [] }; out.push(fila); } fila.c.push(i); }
    }
  } finally { await tarea.destroy(); }
  return unir(out);
}

async function leerPdf(buffer) {
  const fs = await renglones(buffer);
  exigir(fs.length > 3, 'Este PDF es una imagen escaneada, sin texto', 'sin_texto');
  return leerTabla(fs, 'pdf');
}
module.exports = { leerPdf, aNum };
