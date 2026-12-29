# Electron para FreeFrame test2

Esta es una copia de trabajo independiente de `.backup/electron-app`. La aplicación no trae
ningún servidor de fábrica: la dirección de la API se configura en **Herramientas →
Configurar servidor**, que la comprueba (`GET /hls-ingest/desktop-server`) antes de
guardarla. La ingesta, las alertas y la consulta de actualizaciones usan ese mismo
servidor, y la dirección de la web la informa el propio servidor (`FRONTEND_URL`).
Cambiar de servidor cierra la sesión; la cola y el historial locales se conservan.
La aplicación guarda sesión, historial y colas en `FreeFrame-desktop-test2`.

Introduce solamente servidores de confianza: recibirán tu contraseña. No se ha validado el aislamiento del historial local entre
distintos servidores: utiliza esta copia únicamente con una instancia de prueba.

El bucket de test2 se comparte con producción: el borrado definitivo y la cancelación
de subidas borran archivos de R2.

## Ejecutar la app desde el código (sin descargarla)

```bash
cd apps/desktop
npm ci                 # una vez, o cuando cambie package-lock.json
mkdir -p bin && cp /ruta/al/ffmpeg bin/ffmpeg   # FFmpeg verificado (ver abajo)
npm run dev            # compila y abre la app con el código de esta rama
```

Después de cada cambio basta cerrar la app y volver a ejecutar `npm start`
(`npm run dev` además recompila `better-sqlite3` para Electron). Sin `bin/ffmpeg`
la app abre, pero no puede convertir.

La app abierta desde el código usa la misma carpeta de datos que la instalada
(`FreeFrame-desktop-test2`): misma sesión, servidor, cola e historial. Cierra una antes
de abrir la otra. Con el servidor `https://test2-freeframe-api.practis.pe` trabaja sobre
la base de datos, el Redis y el bucket reales de test2.

Flujo de trabajo: los cambios de la app se hacen y prueban en `feat/desktop`; cuando
están listos se unen a `feat/frontend`, que es la rama que manda (despliega test2 y
publica la app).

FFmpeg fijado: release `autobuild-2026-11-30-12-45` de `BtbN/FFmpeg-Builds`,
`ffmpeg-N-129410-g7deb6639f9-linux64-gpl.tar.xz`
(sha256 `d6f0959892078e58b7e1c7f90c00a8385c69bbcbfbce7a26f53892523ab972d7`) y
`ffmpeg-N-129410-g7deb6639f9-win64-gpl.zip`
(sha256 `18fbb8bf7aea6afd9defd850778e71f5944131b7cab49f5e32931fe8826a3822`).

## Publicación

Cada push a `feat/frontend` que toque código de `apps/desktop/` ejecuta
`.github/workflows/desktop-release.yml`: pruebas, compilación del `.exe` portable y del
`.AppImage` con ese FFmpeg verificado, y una release `desktop-vX.Y.Z` nueva (último
número + 1) marcada como la más reciente. La web descarga siempre de
`releases/latest` y la API (`DESKTOP_VERSION_SOURCE=github`) informa esa versión a la
app para avisar de la actualización.

Pruebas locales: `npm run typecheck`, `npm test` y después `npm run test:db`.
