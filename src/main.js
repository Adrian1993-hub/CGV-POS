'use strict';
// Ventana de escritorio (Electron). Arranca el servidor local y abre la pagina de la PC.
const { app, BrowserWindow } = require('electron');
const path = require('path');
const { crearServidor } = require('./server');

let servidor;

async function arrancar() {
  // Los datos viven en la carpeta de usuario de Windows, no dentro del programa.
  const dataDir = path.join(app.getPath('userData'), 'datos');
  servidor = crearServidor({ dataDir, puerto: 3030 });
  const puerto = await servidor.iniciar();
  const win = new BrowserWindow({ width: 1100, height: 760, title: 'CGV POS' });
  win.setMenuBarVisibility(false);
  win.loadURL('http://localhost:' + puerto + '/');
}

app.whenReady().then(arrancar);
app.on('window-all-closed', async () => {
  if (servidor) await servidor.detener();
  app.quit();
});
