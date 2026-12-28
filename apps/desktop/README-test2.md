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

La integración de Ingest en test2 es experimental. Las cargas PUT están desactivadas
y faltan las purgas y la gestión de huérfanos; no activar operaciones inseguras en el
bucket compartido con producción. La comprobación de la ruta de ingesta sin iniciar
sesión solo indica que la ruta responde, no que la carga esté habilitada. Se necesita
una cuenta de prueba y un almacenamiento aislado para validar el flujo completo.

Para compilar y ejecutar las pruebas: `npm run typecheck` y `npm test`. Esta copia
no incluye binarios FFmpeg: el empaquetado requiere proporcionar el binario compatible
en `bin` según la plataforma, sin copiarlo desde fuentes no verificadas.
