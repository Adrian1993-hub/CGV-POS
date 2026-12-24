'use strict';
// Lee la factura electronica de Panama (DGI, raiz rFE). Es exacto y no necesita internet.
const { XMLParser } = require('fast-xml-parser');
const { exigir, centavos, r4, texto } = require('../core/util');

const TASAS = { '00': 0, '01': 7, '02': 10, '03': 15 };
const parser = new XMLParser({ removeNSPrefix: true, ignoreAttributes: true, parseTagValue: false, trimValues: true, isArray: (n) => n === 'gItem' });

// Algunos proveedores mandan el rFE solo y otros dentro de un sobre (xContFe, xFe...).
function hallar(nodo, clave, prof = 0) {
  if (!nodo || typeof nodo !== 'object' || prof > 12) return undefined;
  if (nodo[clave] !== undefined) return nodo[clave];
  for (const v of Object.values(nodo)) {
    let r = hallar(v, clave, prof + 1);
    // Hay sobres que traen el rFE como texto (CDATA) dentro de otro XML.
    if (r === undefined && clave === 'rFE' && typeof v === 'string' && v.includes('<') && v.includes('rFE')) r = hallar(parser.parse(v), clave, prof + 1);
    if (r !== undefined) return r;
  }
  return undefined;
}
const num = (v) => { const n = Number(texto(v)); return texto(v) === '' || !Number.isFinite(n) ? 0 : n; };

function leerXml(contenido) {
  const s = Buffer.isBuffer(contenido) ? contenido.toString('utf8') : String(contenido);
  exigir(!/<!DOCTYPE|<!ENTITY/i.test(s), 'XML no permitido');
  let doc; try { doc = parser.parse(s.replace(/^\uFEFF/, ''), true); } catch { exigir(false, 'El XML está dañado o incompleto'); }
  const fe = hallar(doc, 'rFE');
  exigir(fe && fe.gItem && fe.gTot, 'Este XML no es una factura electrónica de Panamá (no trae rFE)');
  const g = fe.gDGen || {}, em = g.gEmis || {}, ruc = em.gRucEmi || {}, tot = fe.gTot, avisos = [];
  const lineas = fe.gItem.map((i, n) => {
    const pr = i.gPrecios || {}, imp = i.gITBMSItem || {}, isc = num((i.gISCItem || {}).dValISC), cod = i.gCodItem || {};
    const cantidad = num(i.dCantCodInt), t = texto(imp.dTasaITBMS).padStart(2, '0');
    let itbms = TASAS[t]; if (itbms === undefined) { itbms = 0; avisos.push(`Línea ${n + 1}: tasa de ITBMS desconocida (${t})`); }
    // dPrItem ya viene con el descuento aplicado. El ISC se suma porque es costo, no se recupera.
    const neto = (pr.dPrItem !== undefined ? num(pr.dPrItem) : r4(cantidad * (num(pr.dPrUnit) - num(pr.dPrUnitDesc)))) + num(pr.dPrAcarItem) + num(pr.dPrSegItem) + isc;
    if (!(cantidad > 0)) avisos.push(`Línea ${n + 1}: sin cantidad`);
    return { codigo: texto(i.dCodProd), gtin: texto(cod.dGTINCom || i.dGTINCom).replace(/^0+$/, ''), descripcion: texto(i.dDescProd), unidad: texto(i.cUnidad), cantidad, costo_bulto: cantidad ? r4(neto / cantidad) : 0, importe_c: centavos(neto), itbms, itbms_c: centavos(num(imp.dValITBMS)) };
  });
  const suma = lineas.reduce((a, l) => a + l.importe_c + l.itbms_c, 0), total_c = centavos(num(tot.dVTot)), itbms_c = centavos(num(tot.dTotITBMS));
  if (Math.abs(suma - total_c) > Math.max(2, lineas.length)) avisos.push(`Las líneas suman $${(suma / 100).toFixed(2)} y la factura dice $${(total_c / 100).toFixed(2)}`);
  const tipo = texto(g.iDoc);
  if (['04', '06', '4', '6'].includes(tipo)) avisos.push('OJO: esto es una NOTA DE CRÉDITO, no una compra. No la apruebe como entrada.');
  let cufe = texto(hallar(doc, 'dCUFE')); if (!cufe && /^FE/i.test(texto(fe.dId))) cufe = texto(fe.dId);
  return {
    metodo: 'xml', cufe: cufe.toUpperCase() || null, proveedor: { nombre: texto(em.dNombEm), ruc: texto(ruc.dRuc) }, factura: [texto(g.dPtoFacDF), texto(g.dNroDF)].filter(Boolean).join('-'),
    fecha: texto(g.dFechaEm).slice(0, 10), sub_c: total_c - itbms_c, itbms_c, total_c, lineas, avisos,
  };
}
// El QR de la factura solo trae un enlace con el CUFE.
function cufeDe(s) { const m = /FE\d{2}[0-9A-Z-]{40,80}/i.exec(texto(s).replace(/['’]/g, '-')); return m ? m[0].toUpperCase() : null; }
module.exports = { leerXml, cufeDe };
