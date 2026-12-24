# CGV POS 11

Punto de venta e inventario de Comerciales García Vanegas. Programa de Windows (Electron + SQLite); los teléfonos se conectan por la WiFi del local, sin instalar nada. Funciona sin internet.

## Empezar

1. Descargue el instalador: pestaña **Actions** → *Instalador Windows* → la corrida más reciente en verde → **CGV-POS-instalador** (abajo). Descomprima y ejecute el `.exe`. Windows puede avisar "editor desconocido" porque no está firmado: *Más información → Ejecutar de todas formas*.
2. Al abrir, cree el administrador y su PIN. No hay PIN de fábrica.
3. **Ajustes**: ponga una segunda carpeta de respaldo (Google Drive) y cree los usuarios.
4. En el teléfono abra la dirección que sale en **Inicio**. Si no carga, permita *CGV POS* en el Firewall de Windows para redes privadas.

## Reglas

- El precio se escribe sin ITBMS; el impuesto se suma al cobrar.
- Ninguna factura de proveedor cambia el inventario hasta que una persona la aprueba.
- XML: exacto. PDF digital: se lee y se comprueba que las líneas sumen el total. Foto, PDF escaneado y QR: quedan en la bandeja y las líneas se escriben viendo la imagen.
- Anular deja rastro y devuelve inventario, costo y dinero. Un cierre de caja ya hecho no se altera: el dinero devuelto sale de la caja de hoy.
- Si se olvida cerrar la caja, queda "sin contar" hasta que alguien cuente.
- Los comprobantes que imprime son **no fiscales**; lo fiscal lo emite Factura Libre.

## Código

| Carpeta | Qué hay |
|---|---|
| `src/core` | Base de datos, respaldos y reglas del negocio |
| `src/facturas` | Lectura de XML y PDF, bandeja y emparejamiento |
| `src/export` | Factura Libre y Excel Administrativo |
| `public` | Pantallas de PC y teléfono |
| `test` | Pruebas (`npm test`). Todos los datos son inventados |

`npm install`, `npm test`, `npm start`. **No suba aquí bases de datos, facturas reales ni el Excel Administrativo.**
