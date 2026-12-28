# Informe de trabajo — 28 de diciembre de 2026

Este informe recoge el trabajo realizado o revisado durante el 28 de diciembre de 2026. Los cambios anteriores se mencionan únicamente cuando ayudan a entender el resultado. La fecha se comprobó con el reloj local.

**Estado al cerrar el informe:** las modificaciones de la limpieza siguen en la copia local, algunas preparadas para commit y otras sin preparar o sin seguimiento. Los dos commits remotos integrados ya están en la rama. No se hizo commit ni push de esta limpieza, ni se cambió la configuración de Dokploy o se desplegó. La rama local `feat/frontend` quedó en `22bd222`, coincidiendo con la referencia remota consultada durante la sesión.

## 1. Investigación del almacenamiento y el rendimiento

- Se revisó cómo se organizan los objetos en el almacenamiento compatible con S3 y cómo se relacionan con las claves guardadas en la base de datos. Se estudió la posibilidad de agruparlos por proyecto, pero **no se migraron ni borraron objetos** ni se cambió la estructura del bucket.
- Se identificó que test2 comparte almacenamiento con producción. Separar el bucket o utilizar una separación por entorno correctamente aplicada debe preceder cualquier barrido de objetos huérfanos o migración de rutas; una base de datos independiente por sí sola no protege los objetos compartidos.
- Para explicar la lentitud al abrir proyectos, se midieron las consultas de la API en un caso con 32 carpetas. La base de datos utilizada en esa medición era remota, por lo que cada consulta añadía latencia. El listado hacía aproximadamente **67 consultas y tardaba 7,5 segundos**; además, la web pedía el contenido de cada carpeta por separado para dibujar sus miniaturas.
- Se comprobó que generar una URL firmada no requiere por sí solo una consulta de red al almacenamiento. Las imágenes sí deben descargarse después y las URLs cambiantes pueden limitar el aprovechamiento de la caché del navegador. La medición no demuestra que R2 sea la causa de toda la demora ni es una prueba de carga de producción.
- Se evaluó una migración del backend a Node.js. Se decidió **mantener Python y optimizar el código existente**, evitando una reescritura amplia de API, tareas y migraciones solo para intentar mejorar la velocidad.

## 2. Carga de proyectos y carpetas

### Evitar estados vacíos incorrectos

- Se corrigió la vista de un proyecto para mantener los indicadores de carga hasta recibir tanto los videos como las carpetas. Antes podía aparecer «No assets» entre ambas respuestas aunque el proyecto sí tuviera contenido.
- Si falla la carga inicial de proyectos o carpetas, ahora se muestra un mensaje con **Reintentar** en lugar de presentar el contenido como vacío. Si una actualización falla cuando ya había datos, se conservan los datos disponibles en pantalla.
- Se añadieron textos en español e inglés y pruebas para el estado de carga y el reintento.

### Reducir consultas y peticiones

- En `apps/api/routers/folders.py` se agruparon los recuentos de elementos y la obtención de hasta tres portadas por carpeta. La respuesta del listado incorpora `thumbnail_urls`; la tarjeta ya no necesita una petición adicional por cada carpeta para conseguir esas imágenes.
- Se mantuvieron las reglas de visibilidad de versiones y la exclusión de archivos borrados y de las formas de onda de audio como portada. Se añadió `apps/api/tests/test_folder_listing_batched.py` para comprobar recuentos, miniaturas y número de consultas con PostgreSQL.
- En la misma medición de 32 carpetas, el listado pasó aproximadamente de **67 a 6 consultas** y de **7,5 a 0,8 segundos**, eliminando las 32 peticiones adicionales por tarjeta. Son cifras observadas en ese entorno, no una garantía para todos los proyectos ni una medición de la carga completa en producción.

## 3. Panel «Subidas»

- Se tradujeron al español e inglés los títulos, estados y mensajes vacíos del panel; también se alineó su cabecera y se retiró el botón que limpiaba el historial visible.
- Tras la limpieza del flujo antiguo del navegador, el panel quedó centrado en los trabajos de la aplicación de escritorio: procesos activos, fallidos o cancelados, y archivos propios recientes. La marca roja indica fallos, no cancelaciones.
- La pestaña de completados consulta solo los **20 archivos propios más recientes** y muestra los que están listos; no es un historial completo ni tiene paginación. Las demás partes de la web aún pueden tener traducciones pendientes.

## 4. Retirada del procesamiento y la subida antigua desde la web

La decisión fue conservar la preparación y subida de video en Electron mediante Ingest, no volver a procesar video en el servidor ni en el navegador. La carga de imágenes de portada desde la web es una función distinta y no se retiró por esta limpieza.

### API y tareas

- Se retiraron `packages/transcoder/`, las tareas y utilidades del procesamiento multimedia de servidor ya deshabilitado, y código auxiliar relacionado con el flujo antiguo. Se ajustaron los Dockerfiles, configuración, documentación y pruebas afectadas.
- Se retiraron las rutas antiguas `/upload/*`, `POST /assets/{id}/versions` y `POST /assets/{id}/apply-watermark`. Las rutas de creación de subida y procesamiento ya estaban retiradas antes; ahora el código de esas rutas no está. **La eliminación cambia la compatibilidad de la API**: los clientes antiguos no deben asumir que recibirán el mismo error, y el antiguo endpoint de cancelación `/upload/abort` también se eliminó.
- Se conservaron las rutas de Ingest usadas por la aplicación de escritorio, `GET /assets/{id}/versions`, la configuración de marcas de agua que sigue siendo útil, las operaciones de almacenamiento y las tareas de correo y mantenimiento que no dependen del transcodificador.
- La API de ajustes de instancia ya no devuelve los campos de tamaño de parte de subida ni compresión retirados. Las columnas históricas permanecen en la base de datos; no se creó una migración para borrarlas. Una actualización con esos campos ahora los ignora en vez de responder con el error de retirada anterior.

### Interfaz web

- Se retiraron la cola de subida del navegador, sus controles, el aviso de nueva versión en cola y el arrastre de archivos del equipo hacia proyectos o carpetas. Soltar un archivo se rechaza para evitar que el navegador abandone la página.
- Se conservó el movimiento por arrastre de videos y carpetas dentro de la biblioteca. El panel de Subidas mantiene el seguimiento de los trabajos de Electron; cerrar sesión ya no muestra la confirmación específica de subidas del navegador.
- Se adaptaron o retiraron pruebas del flujo eliminado. También se quitó el antiguo conjunto Playwright de `e2e/`, muy ligado a la subida desde el navegador y su infraestructura, junto con su comprobación de CI y su entrada de Dependabot. **No se creó un reemplazo de pruebas de extremo a extremo**, por lo que esa cobertura queda pendiente.

## 5. Organización de archivos y despliegue

- Se revisó el árbol del repositorio excluyendo dependencias y builds. La estructura principal se conserva separada en `apps/api`, `apps/web` y `apps/desktop`; no se movió la API dentro de la web, pues tienen procesos y dependencias diferentes.
- Se eliminaron las copias duplicadas de logos de `apps/assets/` y los archivos sin referencias internas `apps/web/public/logo.png` y `apps/web/public/logo.svg`. Se conservaron los recursos usados por web y escritorio. **Enlaces externos antiguos** a esos dos nombres de `public/` podrían dejar de funcionar.
- Se retiraron el instalador heredado, sus pruebas y los antiguos archivos Compose de producción y sus variantes. El Compose de despliegue se movió a **`docker-compose.yml`** en la raíz y el de desarrollo aislado quedó como **`docker-compose.local.yml`**. Por tanto hay un archivo de despliegue y otro separado para desarrollo local.
- Se actualizaron los contextos de construcción, las comprobaciones de CI y las referencias en `README.md`, `AGENTS.md`, `.env.example` y la documentación. `docs/deployment.md` describe la configuración actual de prueba, almacenamiento, correo, copias de seguridad y sus limitaciones.
- Se retiraron los archivos de Turborepo y sus manifiestos de la raíz que no se utilizaban; cada aplicación conserva sus propias dependencias. `pytest.ini` pasó a `apps/api/`. También se retiraron `CODE_OF_CONDUCT.md` y el resumen `CONTRIBUTING.md` de la raíz; la guía de contribución permanece en `docs/contributing.md`.
- Se actualizó `SECURITY.md` y el enlace para informar vulnerabilidades del repositorio. Se conservaron la licencia y la atribución al proyecto original.
- Se eliminaron archivos locales ignorados de entornos anteriores y cachés identificadas como sobrantes. El `.env` activo se conservó. Se informó de que las credenciales de una base de datos antigua dejaron de estar en los archivos locales eliminados; no se comprobó si existe otra copia. No se eliminaron volúmenes o imágenes de Docker pendientes de revisión, ni `.backup/`, `.venv/` o la build local en uso.

## 6. Actualización de la rama y seguridad

- A petición del usuario, se integraron mediante avance rápido los dos commits remotos disponibles de esta jornada: `26a9f63`, con mejoras en reconexión de subidas y seguimiento en tiempo real, y `22bd222`, con cambios de la aplicación de escritorio 1.0.10. Esos commits se incorporaron; no se atribuye aquí su autoría a la limpieza local.
- Se conservaron los cambios locales durante la actualización y se resolvieron los conflictos del panel y la barra lateral. Se creó una copia temporal de seguridad de los cambios antes de integrarlos; no forma parte del repositorio.
- Tras recibir las reglas para el repositorio público, se verificó que la rama local estaba sobre el historial reescrito y que coincidía con la referencia remota consultada. Se revisaron patrones de datos sensibles en los cambios y archivos rastreados, sin encontrar una filtración; una búsqueda por patrones no garantiza detectar todos los formatos posibles.
- No se añadieron valores de `.env`, credenciales, direcciones reales de servidores ni rutas personales a este informe. La revisión de lo que vaya a incluirse en cada commit sigue siendo obligatoria.

## 7. Comprobaciones realizadas

| Comprobación | Resultado observado |
|---|---|
| Suite de API con PostgreSQL temporal aislado | Última ejecución completa: **1222 aprobadas, 10 fallidas y 12 omitidas**. Los 10 fallos coincidían con los conocidos en las pruebas de CORS, proxy HLS y compatibilidad S3 no AWS. |
| Suite web completa | En la ejecución posterior a la limpieza web: **1225 aprobadas y 23 fallidas**; los fallos coincidían con pruebas anteriores de selección de carpetas y del panel de comentarios oculto. No se volvió a ejecutar la suite completa después de todos los cambios posteriores de organización. |
| TypeScript web | `pnpm --filter web exec tsc --noEmit` pasó en las comprobaciones posteriores a la reorganización. |
| Pruebas focalizadas | Pasaron las pruebas seleccionadas de carga de biblioteca, panel de Subidas, barra lateral, configuración y recursos de marca en las ejecuciones correspondientes. |
| Aplicación de escritorio | Tras integrar los commits remotos pasaron sus comprobaciones de tipos, construcción y pruebas seleccionadas de registros, interfaz, reconciliación y cliente FreeFrame. No se probó una subida real de extremo a extremo contra la API actualizada. |
| Docker y CI | La imagen local de la API se construyó; ambos archivos Compose pasaron su validación de configuración y el workflow pasó `actionlint`. Esto no equivale a desplegar ni verificar el funcionamiento en Dokploy. |
| Formato y cambios | `git diff --check` pasó. El lint web seguía bloqueado por 20 errores en una carpeta residual de build con archivos propiedad de otro usuario. |
| Build web | La compilación llegó a procesar las rutas, pero una ejecución terminó con `SecurityFatalError` para la versión instalada de Next.js. No se actualizó la dependencia ni se verificó una build final sin ese problema. |

No se realizó una comprobación visual completa en navegador ni una prueba de extremo a extremo de las funciones afectadas. Tampoco se hicieron pruebas de escritura sobre el bucket compartido ni se desplegó producción.

## 8. Pendientes y precauciones

1. **Antes de cualquier push**, coordinar que la ruta del Compose de test2 en Dokploy cambie de `./deploy/docker-compose.test2.yml` a `./docker-compose.yml`. El despliegue automático usa la ruta anterior; si se publica primero, el despliegue puede fallar. No se cambió esa configuración durante esta sesión.
2. La consulta de solo lectura de esta jornada mostró que producción tenía una configuración propia que todavía construía desde el proyecto original y conservaba un worker de transcodificación. Los cambios locales del repositorio **no modifican por sí solos esa instalación**.
3. El Compose de prueba no incluye workers de Celery: correo en cola, limpieza programada y medición de almacenamiento no se ejecutan allí. No activarlos sobre un bucket compartido sin evaluar antes el aislamiento y el riesgo de borrado. El archivo conserva activada la opción `HLS_INGEST_ALLOW_UNSAFE_PUT`; requiere una revisión de seguridad antes de tratar esa configuración como segura para producción.
4. Revisar las 23 pruebas web y los 10 fallos de API señalados, el lint y la build; volver a ejecutar las comprobaciones pertinentes tras la integración final. La suite Playwright retirada no tiene sustituto todavía.
5. Probar la navegación y el movimiento de elementos en navegador, y el flujo Electron–Ingest completo en un entorno con datos y almacenamiento aislados. Las mejoras de rendimiento aún no se han medido como experiencia completa en producción.
6. Revisar los cambios preparados, no preparados y archivos sin seguimiento antes de cualquier commit. En particular, `apps/web/stores/uploads-panel-store.ts` y las nuevas pruebas de carga y carpetas deben considerarse en esa revisión. No incluir secretos ni realizar push o cambios de rama sin autorización.
