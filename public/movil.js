'use strict';
// Telefono: manda facturas a la bandeja y consulta precio y existencia. No aprueba ni cobra.
const raiz = $('#raiz');
// Reduce la foto y la pasa a JPG (los iPhone guardan HEIC, que la PC no puede mostrar).
async function preparar(f) {
  if (!f.type.startsWith('image/')) return f;
  const url = URL.createObjectURL(f);
  try {
    const im = new Image(); im.src = url; await im.decode(); const k = Math.min(1, 2600 / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    return await new Promise((ok) => c.toBlob((b) => ok(b || f), 'image/jpeg', 0.88));
  } catch { return f; } finally { URL.revokeObjectURL(url); }
}
function inicio({ usuario, cobra_itbms: cobra }) {
  raiz.innerHTML = `<div class="movil"><h1>Hola, ${esc(usuario.nombre)}</h1>
    <label class="foto">📷 Foto de factura<input id="foto" type="file" accept="image/*"></label>
    <p class="mut">Buena luz, sin sombras y la factura completa. Si tiene varias páginas, mande una foto por página y avise en la PC.</p>
    <label class="foto" style="background:var(--card);color:var(--ink)">📄 Subir XML o PDF<input id="doc" type="file" accept=".xml,.pdf,text/xml,application/xml,application/pdf" multiple></label>
    <div id="lista" aria-live="polite"></div>
    <div class="card"><label>Consultar precio y existencia<input id="q" placeholder="Nombre o código" autocomplete="off"></label><div id="res"></div></div>
    <button class="b" id="salir">Salir</button></div>`;
  const enviar = async (ev) => {
    for (const f of [...ev.target.files]) {
      const d = document.createElement('div'); d.className = 'card'; d.textContent = 'Enviando…'; $('#lista').prepend(d);
      const ir = async () => {
        d.className = 'card'; d.textContent = 'Enviando…';
        try { const r = await subir('factura', await preparar(f)); d.className = 'card ok'; d.textContent = r.repetida ? 'Esa factura ya estaba registrada.' : r.lineas ? `Recibida: ${r.lineas} productos leídos. Falta revisarla en la PC.` : 'Recibida. La PC la está leyendo; falta revisarla en la PC.'; }
        catch (e) { d.className = 'card bad'; d.textContent = 'No se envió: ' + e.message + ' '; const b = document.createElement('button'); b.className = 'b'; b.textContent = 'Reintentar'; b.onclick = ir; d.append(b); }
      }; await ir();
    } ev.target.value = '';
  };
  $('#foto').onchange = enviar; $('#doc').onchange = enviar; $('#salir').onclick = async () => { try { await api('salir'); } catch { /* ya salio */ } alSalir(); };
  let t; $('#q').oninput = (ev) => { clearTimeout(t); t = setTimeout(async () => { const q = ev.target.value.trim(); try { $('#res').innerHTML = q ? (await api('productos', { q, limite: 12 })).map((p) => `<p><b>${esc(p.nombre)}</b><br>${usd(p.oferta_activa ? p.precio_oferta_c : p.precio_c)}${cobra && p.itbms ? ' + ITBMS' : ''} · hay ${p.stock} ${esc(p.unidad)}</p>`).join('') || '<p class="mut">Sin resultados.</p>' : ''; } catch (e) { toast(e.message); } }, 250); };
}
entrada(raiz, inicio).catch((e) => { raiz.innerHTML = `<div class="centro card">${esc(e.message)}</div>`; });
