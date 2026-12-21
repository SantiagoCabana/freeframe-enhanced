# Electron para FreeFrame test2

Esta es una copia de trabajo independiente de `.backup/electron-app`. La API y la
ingesta utilizan `https://test2-freeframe-api.example.test`; la web utiliza
`https://test2-freeframe.example.test`. La aplicación guarda sesión, historial y colas
en `FreeFrame-desktop-test2`, separado de la instalación anterior.

El inicio de sesión permite cambiar la URL HTTPS de la API; la ingesta usa esa misma
dirección. Introduce solamente servidores de confianza: recibirán tu contraseña.
No se deduce la dirección web para otros servidores, por lo que sus enlaces de
proyecto no se generan automáticamente. Alertas y consulta de actualizaciones siguen
configuradas para test2. No se ha validado el aislamiento del historial local entre
distintos servidores: utiliza esta copia únicamente con una instancia de prueba.

La integración de Ingest en test2 es experimental. Las cargas PUT están desactivadas
y faltan las purgas y la gestión de huérfanos; no activar operaciones inseguras en el
bucket compartido con producción. La comprobación de la ruta de ingesta sin iniciar
sesión solo indica que la ruta responde, no que la carga esté habilitada. Se necesita
una cuenta de prueba y un almacenamiento aislado para validar el flujo completo.

Para compilar y ejecutar las pruebas: `npm run typecheck` y `npm test`. Esta copia
no incluye binarios FFmpeg: el empaquetado requiere proporcionar el binario compatible
en `bin` según la plataforma, sin copiarlo desde fuentes no verificadas.
