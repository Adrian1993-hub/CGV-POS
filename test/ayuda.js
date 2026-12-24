'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { Nucleo } = require('../src/core/nucleo'); const { Bandeja } = require('../src/facturas/bandeja');
const DIA = 864e5;
function nuevo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgv-')), reloj = { t: Date.parse('2026-12-10T15:00:00Z') };
  const n = new Nucleo(dir, { ahora: () => (reloj.t += 1000) }), admin = n.iniciar({ nombre: 'Adrian', pin: '4829' });
  n.cambiarRegimen(admin, { contribuyente: true, confirmo: true }); // casi todas las pruebas usan impuesto; las del otro regimen lo apagan
  const prov = n.guardarProveedor(admin, { nombre: 'Distribuidora Prueba', ruc: '155-222-333' });
  const prod = (x = {}) => n.guardarProducto(admin, { sku: 'P' + Math.random().toString(36).slice(2, 8), nombre: 'Producto', precio_c: 1000, itbms: 7, ...x });
  return { dir, reloj, n, admin, prov, prod, bandeja: () => new Bandeja(n, dir), fin: () => { try { n.cerrar(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); } };
}
const linea = (n, cod, desc, cant, unit, tasa, gtin) => { const neto = +(cant * unit).toFixed(2), imp = +(neto * { '00': 0, '01': 0.07, '02': 0.1, '03': 0.15 }[tasa]).toFixed(2); return { neto, imp, xml: `<gItem><dSecItem>${n}</dSecItem><dDescProd>${desc}</dDescProd><dCodProd>${cod}</dCodProd><cUnidad>und</cUnidad><dCantCodInt>${cant}</dCantCodInt><gPrecios><dPrUnit>${unit}</dPrUnit><dPrItem>${neto}</dPrItem><dValTotItem>${(neto + imp).toFixed(2)}</dValTotItem></gPrecios>${gtin ? `<gCodItem><dGTINCom>${gtin}</dGTINCom></gCodItem>` : ''}<gITBMSItem><dTasaITBMS>${tasa}</dTasaITBMS><dValITBMS>${imp}</dValITBMS></gITBMSItem></gItem>` }; };
const CUFE = 'FE0120000155222333-2-2020-4400002026121000000012340010112345678901';
function xml(lineas, { cufe = CUFE, iDoc = '01', sobre = true, prefijo = '' } = {}) {
  const ls = lineas.map((l, i) => linea(i + 1, ...l)), net = ls.reduce((a, l) => a + l.neto, 0), imp = ls.reduce((a, l) => a + l.imp, 0);
  let fe = `<rFE xmlns="http://dgi-fep.mef.gob.pa"><dVerForm>1.00</dVerForm><dId>${cufe}</dId><gDGen><iDoc>${iDoc}</iDoc><dNroDF>0000001234</dNroDF><dPtoFacDF>001</dPtoFacDF><dFechaEm>2026-12-09T10:00:00-05:00</dFechaEm><gEmis><gRucEmi><dTipoRuc>2</dTipoRuc><dRuc>155-222-333</dRuc><dDV>44</dDV></gRucEmi><dNombEm>Distribuidora Prueba</dNombEm></gEmis></gDGen>${ls.map((l) => l.xml).join('')}<gTot><dTotNeto>${net.toFixed(2)}</dTotNeto><dTotITBMS>${imp.toFixed(2)}</dTotITBMS><dVTot>${(net + imp).toFixed(2)}</dVTot></gTot></rFE>`;
  if (prefijo) fe = fe.replace(/<(\/?)([a-zA-Z])/g, `<$1${prefijo}:$2`).replace('xmlns=', `xmlns:${prefijo}=`);
  return Buffer.from('<?xml version="1.0" encoding="UTF-8"?>' + (sobre ? `<rContFe><xFe>${fe}</xFe><xProtFe><rProtFe><gInfProt><dCUFE>${cufe}</dCUFE></gInfProt></rProtFe></xProtFe></rContFe>` : fe));
}
module.exports = { nuevo, xml, CUFE, DIA };
