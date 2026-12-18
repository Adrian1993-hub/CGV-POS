# CGV POS 11.0

Punto de venta y control de inventario de Comerciales García Vanegas (Aserrío de Gariché, Bugaba, Chiriquí).
Programa de Windows (Electron + SQLite). Los teléfonos se conectan por la WiFi del local, sin instalar nada.

## Estado: paso 0 (prueba mínima)

- Base de datos SQLite en un solo archivo (`node:sqlite`, sin módulos nativos).
- Servidor local con página para la PC (`/`) y página para el teléfono (`/movil`) que envía fotos de facturas.
- Exportador a Factura Libre: llena la plantilla oficial `assets/plantilla_productos_FL.xlsx`
  (hoja `Productos`, 10 columnas) y valida contra su hoja `Valores Permitidos`.
- Respaldo consistente de la base (`VACUUM INTO`).

Pendiente de verificar en la PC real: que `node:sqlite` funcione dentro de Electron en Windows 10, y la cámara en iPhone.

## Uso en desarrollo

```
npm install
npm test
npm run server     # http://localhost:3030
npm start          # ventana de escritorio (Electron)
```

Los datos van a `./data` (ignorado por git). En la app instalada van a la carpeta de usuario de Windows.
Esta versión de prueba no tiene contraseña: usarla solo con datos de prueba y en una red WiFi de confianza.

## Instalador de Windows

GitHub Actions → "Instalador Windows" → Run workflow → descargar el artefacto `CGV-POS-instalador`.
(Flujo sin probar todavía.)
