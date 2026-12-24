'use strict';
// Ventana de escritorio. Arranca el servidor local y abre la pantalla del POS.
const { app, BrowserWindow, dialog, shell } = require('electron');
const path = require('path');
const { crearServidor } = require('./server');

const PRUEBA = process.argv.includes('--prueba'); // la usa GitHub Actions: abre, comprueba y sale
let srv, win;
if (PRUEBA) app.setPath('userData', path.join(app.getPath('temp'), 'cgv-prueba-' + Date.now()));

// Dos programas abiertos a la vez escribirian la misma base: solo se permite uno.
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    try {
      srv = crearServidor({ dataDir: path.join(app.getPath('userData'), 'datos'), puerto: PRUEBA ? 0 : 3030 });
      const puerto = await srv.iniciar(), origen = `http://localhost:${puerto}`;
      win = new BrowserWindow({ width: 1280, height: 800, title: 'CGV POS', show: !PRUEBA, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
      win.setMenuBarVisibility(false);
      win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(origen + '/')) e.preventDefault(); });
      win.webContents.setWindowOpenHandler(({ url }) => { if (url === 'about:blank' || url === origen + '/manual.html' || url.startsWith('blob:' + origen)) return { action: 'allow' }; if (url.startsWith('https://')) shell.openExternal(url); return { action: 'deny' }; });
      await win.loadURL(origen + '/');
      if (PRUEBA) {
        const t = await win.webContents.executeJavaScript('new Promise(r=>setTimeout(()=>r(document.body.innerText),1500))');
        srv.nucleo.iniciar({ nombre: 'Prueba', pin: '4829' }); srv.nucleo.b.respaldar('manual');
        const { leerFoto, apagar } = require('./facturas/foto'), foto = await leerFoto(require('fs').readFileSync(path.join(__dirname, '..', 'assets', 'foto_prueba.jpg')), 'image/jpeg'); await apagar();
        const ok = /administrador/i.test(t) && foto.lineas.length === 4 && foto.total_c === 269816; if (!ok) console.log(JSON.stringify(foto).slice(0, 800)); console.log(ok ? 'PRUEBA OK' : 'PRUEBA FALLO: ' + t, 'electron', process.versions.electron, 'node', process.versions.node);
        await srv.detener(); app.exit(ok ? 0 : 1);
      }
    } catch (e) {
      if (PRUEBA) { console.error(e); app.exit(1); return; }
      dialog.showErrorBox('CGV POS no pudo arrancar', e.code === 'EADDRINUSE' ? 'Otro programa está usando el puerto 3030.' : String(e.message)); app.quit();
    }
  });
  app.on('window-all-closed', async () => { if (srv && !PRUEBA) { await srv.detener(); app.quit(); } });
}
