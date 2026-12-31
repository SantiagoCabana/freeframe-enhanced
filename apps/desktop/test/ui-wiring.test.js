'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { readCssGraph } = require('./helpers/css-source');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8');
const preload = fs.readFileSync(path.join(root, 'src/preload/preload.ts'), 'utf8');
const libraryIpc = fs.readFileSync(path.join(root, 'src/main/features/library/library.ipc.ts'), 'utf8');
const libraryService = fs.readFileSync(path.join(root, 'src/main/features/library/library.service.ts'), 'utf8');
const cssGraph = readCssGraph(path.join(root, 'src/renderer/app/app.css'));
const css = cssGraph.css;
// La vista de la biblioteca remota esta repartida en src/renderer/features/freeframe/library.
// Se concatena para comprobar el cableado de la feature completa sin atarse a un archivo.
const remoteViewDir = path.join(root, 'src/renderer/features/freeframe/library');
const remoteView = fs.readdirSync(remoteViewDir).sort()
  .map((name) => fs.readFileSync(path.join(remoteViewDir, name), 'utf8'))
  .concat(fs.readFileSync(path.join(root, 'src/renderer/features/freeframe/uploads.view.ts'), 'utf8'))
  .join('\n');
const shell = fs.readFileSync(path.join(root, 'src/renderer/app/shell.ts'), 'utf8');
const logsView = fs.readFileSync(path.join(root, 'src/renderer/core/activity-log.ts'), 'utf8');
const freeframeIpc = fs.readFileSync(path.join(root, 'src/main/features/freeframe/freeframe.ipc.ts'), 'utf8');
const freeframeService = fs.readFileSync(path.join(root, 'src/main/features/freeframe/freeframe.service.ts'), 'utf8');
const thumbnailDialog = fs.readFileSync(path.join(root, 'src/renderer/features/freeframe/thumbnail-dialog.ts'), 'utf8');
const app = fs.readFileSync(path.join(root, 'src/renderer/app/app.ts'), 'utf8');
const globalSearch = fs.readFileSync(path.join(root, 'src/renderer/app/global-search.ts'), 'utf8');
const queueView = fs.readFileSync(path.join(root, 'src/renderer/core/publication-queue.ts'), 'utf8');
const activityPanelView = fs.readFileSync(path.join(root, 'src/renderer/features/activity/activity-panel.ts'), 'utf8');
const updateBadgeView = fs.readFileSync(path.join(root, 'src/renderer/app/update-badge.ts'), 'utf8');
const mainProcess = fs.readFileSync(path.join(root, 'src/main/main.ts'), 'utf8');
const downloadService = fs.readFileSync(path.join(root, 'src/main/features/freeframe/download.service.ts'), 'utf8');
const themeView = fs.readFileSync(path.join(root, 'src/renderer/app/theme.ts'), 'utf8');
const publicationService = fs.readFileSync(path.join(root, 'src/main/features/publication/publication.service.ts'), 'utf8');
const publicationRepo = fs.readFileSync(path.join(root, 'src/main/core/db/publication-jobs.repo.ts'), 'utf8');
const jobHeartbeat = fs.readFileSync(path.join(root, 'src/main/features/publication/job-heartbeat.ts'), 'utf8');
const freeframeApi = fs.readFileSync(path.join(root, 'src/main/features/freeframe/api.ts'), 'utf8');
const dropdowns = fs.readFileSync(path.join(root, 'src/renderer/core/dropdowns.ts'), 'utf8');
const floatingMenu = fs.readFileSync(path.join(root, 'src/renderer/core/floating-menu.ts'), 'utf8');
const folderStyleDialog = fs.readFileSync(path.join(root, 'src/renderer/features/freeframe/folder-style-dialog.ts'), 'utf8');
const router = fs.readFileSync(path.join(root, 'src/renderer/app/router.ts'), 'utf8');
const rendererHealth = fs.readFileSync(path.join(root, 'src/main/app/renderer-health.ts'), 'utf8');
const resourceProfile = fs.readFileSync(path.join(root, 'src/main/features/convert/encoding/resource-profile.ts'), 'utf8');
const conversionGate = fs.readFileSync(path.join(root, 'src/main/features/convert/conversion-gate.ts'), 'utf8');
const convertService = fs.readFileSync(path.join(root, 'src/main/features/convert/convert.service.ts'), 'utf8');
const convertView = fs.readFileSync(path.join(root, 'src/renderer/features/convert/convert.view.ts'), 'utf8');
const convertBatch = fs.readFileSync(path.join(root, 'src/main/features/convert/convert-batch.ts'), 'utf8');
const convertIpc = fs.readFileSync(path.join(root, 'src/main/features/convert/convert.ipc.ts'), 'utf8');
const powerGuard = fs.readFileSync(path.join(root, 'src/main/core/power-guard.ts'), 'utf8');
const videosRepo = fs.readFileSync(path.join(root, 'src/main/core/db/videos.repo.ts'), 'utf8');
const uiGuard = fs.readFileSync(path.join(root, 'src/renderer/core/ui-guard.ts'), 'utf8');
const videoPlayer = fs.readFileSync(path.join(root, 'src/renderer/core/video-player.ts'), 'utf8');
const activityLogService = fs.readFileSync(path.join(root, 'src/main/core/activity-log.ts'), 'utf8');
const uploaderService = fs.readFileSync(path.join(root, 'src/main/features/freeframe/uploader.ts'), 'utf8');
const ffmpegRunner = fs.readFileSync(path.join(root, 'src/main/core/ffmpeg/runner.ts'), 'utf8');
const windowsQos = fs.readFileSync(path.join(root, 'src/main/core/windows-qos.ts'), 'utf8');
const activityWatch = fs.readFileSync(path.join(root, 'src/main/app/activity-watch.ts'), 'utf8');
// Los contratos estan repartidos por dominio en src/shared/contracts.
// Se concatenan para comprobarlos completos sin atarse a un archivo.
const contractsDir = path.join(root, 'src/shared/contracts');
const contracts = fs.readdirSync(contractsDir).sort()
  .map((name) => fs.readFileSync(path.join(contractsDir, name), 'utf8'))
  .join('\n');

// Ejecuta el render real de la miga con un DOM minimo: no basta comprobar textos.
{
  const vm = require('vm');
  // El modulo es ESM: se quitan las palabras export para poder correr el fragmento en un vm.
  const compiled = fs.readFileSync(path.join(root, 'dist/renderer/features/freeframe/library/breadcrumbs.js'), 'utf8')
    .replace(/^export /gm, '');
  const script = compiled.slice(compiled.indexOf('function renderBreadcrumbs() {'),
    compiled.indexOf('const breadcrumbResizeObserver'));
  for (const origin of ['', 'Proyecto A', 'Carpeta anidada', 'Video']) {
    const children = [];
    let destination = null;
    const context = {
      view: 'trash', projectId: null, projectName: origin, trail: [],
      breadcrumbsNode: { hidden: true, appendChild: (node) => children.push(node) },
      titleNode: {}, locationTitle: () => 'Papelera', clear: () => { children.length = 0; },
      goToCrumb: (index) => { destination = index; },
      el: (tag, className, text) => ({ tag, className, text,
        addEventListener(event, handler) { this[event] = handler; } })
    };
    vm.runInNewContext(script + '\nrenderBreadcrumbs();', context);
    assert.deepStrictEqual(children.map((node) => node.text), ['Mi biblioteca', '›', 'Papelera']);
    assert.strictEqual(children[2].disabled, true);
    children[0].click();
    assert.strictEqual(destination, -1, 'Mi biblioteca usa la navegacion normal a la raiz');
  }
  const openTrash = remoteView.slice(remoteView.indexOf("document.addEventListener('library:open-trash'"),
    remoteView.indexOf("document.addEventListener('library:go-home'"));
  for (const field of ['setProjectId(null)', "setProjectName('')", 'setCurrentFolderId(null)',
    'setCurrentAsset(null)', 'setTrail([])', "setView('trash')", 'saveNavigation()', 'await load()']) {
    assert(openTrash.includes(field), `abrir Papelera conserva el estado global: ${field}`);
  }
}

assert(mainProcess.includes("backgroundColor: '#f4f6f8'"),
  'la ventana usa el mismo fondo claro que la interfaz durante recargas del renderer');
assert(mainProcess.includes('rendererHealth.attach(')
  && mainProcess.includes('() => isQuitting')
  && rendererHealth.includes('if (isShuttingDown() || reason === \'clean-exit\') return;')
  && rendererHealth.includes("webContents.on('render-process-gone'")
  && rendererHealth.includes('details.exitCode'),
  'un fallo del renderer registra razón/código y activa recuperación controlada');
assert(rendererHealth.includes('MAX_RELOADS_PER_WINDOW = 5')
  && rendererHealth.includes('Se detuvo la recuperación automática'),
  'la recuperación evita ciclos ilimitados de recarga sin rendirse a la primera');
assert(rendererHealth.includes("slice(5)") && rendererHealth.includes("app.getPath('crashDumps')"),
  'los minidumps locales tienen una retención acotada');
assert(rendererHealth.includes("ipcMain.on('renderer:heartbeat'")
  && app.includes('window.api.diagnostics?.heartbeat'),
  'el diagnóstico conserva latencia y memoria recientes del renderer sin rutas ni credenciales');
assert(mainProcess.includes('sendJobSnapshot()'),
  'la cola principal se vuelve a publicar después de cargar o recuperar la interfaz');
assert(mainProcess.includes("app.on('before-quit'") && mainProcess.includes('event.preventDefault()')
  && mainProcess.includes("require('./features/publication/publication.ipc').shutdown()")
  && mainProcess.includes("require('./features/freeframe/download.service').shutdown()")
  && mainProcess.includes('void Promise.all([')
  && mainProcess.indexOf("require('./features/publication/publication.ipc').shutdown()") < mainProcess.indexOf('closeDb()'),
  'el cierre espera al coordinador antes de cerrar SQLite');
assert(remoteView.includes("{ label: 'Descargar', icon: 'download', run: () => downloadAsset(asset) }")
  && remoteView.includes("{ label: 'Nueva versión', icon: 'upload', run: () => newVersion(asset) }")
  && remoteView.indexOf("label: 'Descargar'") > remoteView.indexOf("label: 'Nueva versión'")
  && remoteView.indexOf("label: 'Descargar'") < remoteView.indexOf("label: 'Administrar enlace'"),
  'descargar vive en el menú del video, entre nueva versión y administrar enlace');
assert(!remoteView.includes('downloadPanel') && !remoteView.includes('detail-download'),
  'el panel fijo de descarga ya no ocupa el detalle del video');
assert(remoteView.includes("title: 'Descargar'") && remoteView.includes("heading: 'Calidades disponibles'")
  && remoteView.includes('downloadQualities(asset.id)')
  && remoteView.includes('downloadStart(asset.id, chosen, asset.name)'),
  'elegir calidad en el modal inicia la descarga con el nombre del video');
assert(!remoteView.includes('resumeDownloadWatch')
  && !remoteView.includes("label: 'Cancelar descarga'")
  && !/report\(describe\(/.test(remoteView),
  'el progreso de la descarga ya no se escribe bajo la miga de pan ni se cancela desde el menú');
assert(publicationService.includes('clearTimeout(broadcastTimer)')
  && publicationService.includes('if (stopped) return;')
  && publicationService.includes('await (processing ?? Promise.resolve())'),
  'el coordinador cancela temporizadores y espera callbacks antes de cerrar');
assert(publicationRepo.includes("phase IN ('queued','converting','uploading')")
  && publicationRepo.includes('function resumeAll()'),
  'al recuperar se cancela el trabajo activo y los pendientes esperan una reanudación explícita');
assert(publicationRepo.includes("paused_from=CASE WHEN video_id IS NOT NULL THEN 'uploading' ELSE 'queued' END")
  && publicationRepo.includes("WHERE phase='paused' AND paused_from IN ('queued','uploading')"),
  'un trabajo ya convertido se reanuda subiendo y no vuelve a convertirse desde cero');
assert(remoteView.includes('onOpen: () => {}')
  && !remoteView.includes('onOpen: restore,'),
  'abrir una tarjeta de Papelera no restaura proyectos, carpetas ni videos');
assert(freeframeService.indexOf('active.set(videoId, control);') < freeframeService.indexOf('let lastPersisted')
  && freeframeService.includes('try {\n      onReady?.();')
  && publicationService.includes("update(job.id, { phase: 'uploading', videoId")
  && publicationService.includes('control.abort?.()'),
  'la subida solo se anuncia al estar lista para pausar y cancelar corta la transferencia activa');
assert(activityPanelView.includes("retry: { verb: 'Reintentar'")
  && activityPanelView.includes("job.phase === 'error' && !recoveredConversion")
  && activityPanelView.includes("action === 'retry'")
  && queueView.includes('export async function retryPublication(')
  && preload.includes("ipcRenderer.invoke('publication:retry'"),
  'una fila en error ofrece reintentar y el botón llega hasta el proceso principal');
assert(publicationService.includes('function retry(')
  && publicationService.includes("if (!job || job.phase !== 'error') return false;")
  && publicationService.includes('freeframeService.active.has(job.videoId)')
  && !publicationService.includes('videoId: null,'),
  'reintentar solo actúa sobre un error sin subida viva y conserva el video ya convertido');
// Convertir y subir ocurre en el equipo del usuario y dura horas: sin este
// informe, el resto del proyecto no distingue un vídeo en camino de uno que
// nadie empezó.
assert(publicationService.includes('jobHeartbeat.start(snapshots)')
  && publicationService.includes('jobHeartbeat.stop()')
  && publicationService.includes('jobHeartbeat.nudge()')
  && jobHeartbeat.includes('freeframeService.reportJobs(report)')
  && freeframeService.includes('api.reportDesktopJobs(jobs)')
  && freeframeApi.includes("authed('/desktop-jobs', { method: 'PUT'"),
  'la cola de publicación se informa a FreeFrame para que el equipo la vea');
assert(jobHeartbeat.includes('const BEAT_MS = 15000')
  && jobHeartbeat.includes("queued: 'waiting'")
  && jobHeartbeat.includes("paused: 'waiting'")
  && jobHeartbeat.includes('freeframeService.hasSession()')
  && jobHeartbeat.includes('timer.unref?.()'),
  'el latido traduce la cola, calla sin sesión y no retiene la aplicación al cerrar');

assert(publicationRepo.includes('version_id=@versionId')
  && publicationRepo.includes('changes.versionId === undefined')
  && publicationService.includes('resumeVersionId: job.versionId ?? null')
  && publicationService.includes('update(job.id, { versionId: version }, true);')
  && publicationService.includes("phase: 'cancelled', etaSec: null, pausedFrom: null, versionId: null"),
  'la versión abierta se guarda para reanudar y se descarta al cancelar o completar');
assert(uploaderService.includes('async function loadResumable(')
  && uploaderService.includes('if (file.path === MASTER_NAME) continue;')
  && uploaderService.includes('sizeByPath.get(file.path) === file.sizeBytes')
  && uploaderService.includes('if (cancelled) {\n      await (discard ?? api.abortIngest)(ingest.versionId);'),
  'reanudar salta solo los archivos íntegros y un fallo no cierra la versión');
assert(uploaderService.includes('const MAX_ATTEMPTS = 6;')
  && uploaderService.includes('RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504, 507, 509])')
  && uploaderService.includes('if (!isTransient(error) || transient >= MAX_ATTEMPTS - 1) throw error;'),
  'un error transitorio del almacenamiento se reintenta con espera creciente y un 403 corta de inmediato');
// Un corte de red no es un fallo: la subida espera sin límite y sigue donde iba.
assert(uploaderService.includes('const RECONNECT_DELAYS_MS = [2000, 5000, 10000, 20000, 30000];')
  && uploaderService.includes('await rest(delay, ctx.control);')
  && uploaderService.includes('withReconnect(() => api.completeIngest(')
  && uploaderService.includes('AbortSignal.timeout(PUT_TIMEOUT_MS)')
  && freeframeService.includes("'freeframe.pendingDiscards'")
  && publicationService.includes('void freeframeService.retryPendingDiscards();')
  && publicationService.includes('void freeframeService.discardVersion(uploaded.versionId);')
  && activityPanelView.includes('Reconectando…'),
  'sin red la subida reintenta sola, avisa «Reconectando…» y el descarte de lo cancelado no se pierde');
// Hasta tres videos suben a la vez mientras otro se convierte, pero entre
// todos no abren mas de seis conexiones.
assert(publicationService.includes('const MAX_UPLOADS = 3;')
  && publicationService.includes('uploading.size >= MAX_UPLOADS')
  && uploaderService.includes('const GLOBAL_PUT_LIMIT = 6;')
  && uploaderService.includes('putSlots.run(')
  && !publicationService.includes('while (!stopped)'),
  'la cola sube hasta tres videos a la vez con un tope común de peticiones');
assert(publicationService.includes('eta.sample(')
  && publicationService.includes('eta.reset()')
  && activityPanelView.includes("(job.phase === 'uploading' && !reconnecting)")
  && activityPanelView.includes('faltan ${remaining}'),
  'la subida muestra cuánto falta, y sin red no promete ningún tiempo');
assert(ffmpegRunner.includes('class StderrCollector')
  && ffmpegRunner.includes('NOISE_LINE.test(line)')
  && activityLogService.includes('function tailLines(')
  && activityLogService.includes('function indentDetail(')
  && convertService.includes('espacioLibreEnDisco: formatGiB(freeBefore)'),
  'el reporte de un fallo de conversión conserva la causa real en vez del ruido del muxer');

for (const id of ['logs-clear-btn', 'logs-open-file-btn']) {
  assert(html.includes(`id="${id}"`), `el modal conserva el control ${id}`);
}

for (const removedId of ['logs-test-alert-btn', 'logs-alert-url', 'logs-alert-token',
  'logs-alert-save-btn', 'logs-alert-clear-btn']) {
  assert(!html.includes(`id="${removedId}"`), `el modal ya no muestra ${removedId}`);
}
for (const removedMethod of ['sendTestAlert', 'getAlertConfig', 'saveAlertConfig', 'clearAlertConfig']) {
  assert(!preload.includes(`${removedMethod}:`), `el preload ya no expone logs.${removedMethod}`);
  assert(!logsView.includes(`.${removedMethod}(`), `el visor ya no usa ${removedMethod}`);
}

for (const method of [
  'listErrors'
]) {
  assert(preload.includes(`${method}:`), `el preload expone logs.${method}`);
}

assert(!fs.existsSync(path.join(root, 'src/renderer/features/library')),
  'la pestaña Historial ya no forma parte de la interfaz');
for (const file of ['src/renderer/app/app.ts', 'src/renderer/app/router.ts', 'src/renderer/features/freeframe/uploads.view.ts']) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  assert(!source.includes('views/library.js') && !source.includes("'library'"),
    `${file} ya no depende de la vista Historial`);
}
assert(!html.includes('id="tab-library"') && !html.includes('id="panel-library"'),
  'el shell ya no declara la pestaña ni el panel de Historial');
assert(!remoteView.includes('library:files-dropped'),
  'soltar videos encola desde la propia vista de Subidas, sin puentes a Historial');

assert(libraryIpc.includes("ipcMain.handle('library:refresh'"),
  'el proceso principal registra la reconciliación en library:refresh');
for (const [channel, fn] of [['library:list', 'function list('], ['library:stats', 'function stats(']]) {
  const start = libraryService.indexOf(fn);
  const end = libraryService.indexOf('\nfunction ', start + 1);
  const block = libraryService.slice(start, end === -1 ? undefined : end);
  assert(start !== -1 && !block.includes('reconcileIfPossible'), `${channel} permanece estrictamente local`);
}

assert(html.includes('src="assets/freeframe-icon.svg"'),
  'el shell usa el icono local oficial de FreeFrame');
assert(!html.includes('<span class="app-brand-mark">F</span>'),
  'la marca ya no usa una F de texto');
assert(!activityPanelView.includes("done: '✅ Listo'"),
  'los estados no dependen de emojis con métricas distintas por plataforma');
assert(css.includes('grid-template-columns: minmax(0, 1fr) auto'),
  'la cabecera reserva espacio estable para título y estados');

for (const id of ['remote-new-folder', 'remote-refresh', 'remote-appearance', 'remote-sort', 'tools-trash']) {
  assert(html.includes(`id="${id}"`), `la nueva barra conserva ${id}`);
}
assert(!html.includes('id="remote-trash"'), 'Papelera ya no ocupa la barra del proyecto');
assert(remoteView.includes("onCreateChild: () => createFolderAt(project.id, node.id, node.name)"),
  'cada carpeta del árbol puede crear una hija');
assert(remoteView.includes("onCreateChild: () => createFolderAt(project.id, null, name)"),
  'cada proyecto del árbol puede crear una carpeta raíz');
assert(shell.includes("new CustomEvent('library:open-trash')"),
  'Herramientas abre la papelera mediante el evento de Biblioteca');
assert(shell.includes("getActiveTab() !== 'remote'") && shell.includes("getActiveTab() === 'remote'"),
  'abrir Biblioteca o Papelera no provoca un retorno accidental a la raíz');
assert(remoteView.includes("const key = 'trash:global'")
  && remoteView.includes('window.api.freeframe.deletedProjects()')
  && !remoteView.includes('Elige el proyecto cuya papelera quieres abrir.'),
  'Papelera agrega todos los proyectos sin mostrar selector');
const projectSettingsDialog = fs.readFileSync(path.join(root, 'src/renderer/features/freeframe/project-settings-dialog.ts'), 'utf8');
const projectMenuBody = remoteView.slice(remoteView.indexOf('export function projectActions('),
  remoteView.indexOf('async function editProjectSettings('));
assert(projectMenuBody.includes("label: 'Configuración del proyecto'")
  && !projectMenuBody.includes('Mover a la papelera')
  && !projectMenuBody.includes('trashProject('),
  'el menú del proyecto lleva a su configuración y ya no manda a la papelera directo');
assert(remoteView.includes('const result = await openProjectSettings(project);')
  && remoteView.includes('if (result.trash)')
  && remoteView.includes('await trashProject(project)')
  && remoteView.includes('window.api.freeframe.deleteProject(project.id)'),
  'eliminar el proyecto se hace desde su configuración y sigue pidiendo confirmación');
assert(projectSettingsDialog.includes("const canEdit = loaded.role === 'owner';")
  && projectSettingsDialog.includes('Solo el dueño del proyecto o un administrador puede cambiar esta configuración.')
  && ['project-settings-name', 'project-settings-description', 'project-settings-public',
    'project-settings-poster', 'project-settings-trash', 'project-settings-save']
    .every((id) => projectSettingsDialog.includes(`'${id}'`) || projectSettingsDialog.includes(`"${id}"`) || projectSettingsDialog.includes(`#${id}`) || projectSettingsDialog.includes(id))
  && projectSettingsDialog.includes('window.api.freeframe.updateProject(details.id, changes)')
  && projectSettingsDialog.includes('window.api.freeframe.uploadProjectPoster(details.id, filePath)')
  && projectSettingsDialog.includes('window.api.freeframe.removeProjectPoster(details.id)')
  && !/members|share-links|branding/i.test(projectSettingsDialog),
  'la configuración tiene nombre, descripción, visibilidad, portada y eliminar; sin permisos queda bloqueada');
assert(remoteView.includes('window.api.freeframe.purgeProject(ownerId)')
  && remoteView.includes('todos sus videos, versiones, miniaturas y archivos de R2'),
  'los proyectos eliminados ofrecen purga irreversible explícita');
assert(remoteView.includes('!purgedAssets.includes(asset.id)')
  && remoteView.includes('!purgedFolders.includes(folder.id)')
  && remoteView.includes('trash.assets = trash.assets.filter')
  && remoteView.includes('trash.folders = trash.folders.filter')
  && remoteView.includes('trash.projects = trash.projects.filter'),
  'la purga retira elementos al instante y evita que reaparezcan al refrescar');
// Cancelar limpia en el servidor y eliminar definitivamente borra de verdad:
// ya no hace falta un botón aparte para recoger archivos sueltos.
assert(!remoteView.includes('scanOrphans')
  && !remoteView.includes('purgeOrphans')
  && !html.includes('remote-orphans'),
  'la papelera ya no ofrece «Liberar espacio»');
assert(remoteView.includes('await refreshAfterFailedPurge(response.error)')
  && remoteView.includes('Ya no estaba en la papelera')
  && remoteView.includes('purgedFiles('),
  'si la purga falla se explica en lenguaje claro y la lista se actualiza');
assert(!remoteView.includes('publicationRefreshTimer')
  && remoteView.includes('void reloadProjectTree(projectId)'),
  'terminar una publicación invalida caché sin reconstruir la carpeta visible');
assert(html.includes('id="conversion-profile"')
  && resourceProfile.includes('const BALANCED_SHARE = 0.40')
  && resourceProfile.includes('distributeThreads(cpuBudget, encoderCount)'),
  'Equilibrado se limita al 40% del procesador y reparte un presupuesto global');
assert(resourceProfile.includes('const TURBO_GPU_SHARE = 0.60')
  && html.indexOf('value="turbo3"') < html.indexOf('value="turbo"')
  && html.indexOf('value="turbo"') < html.indexOf('value="balanced"')
  && html.includes('Turbo · 3 a la vez')
  && html.includes('Turbo · 1 a la vez')
  && html.includes('cada uno empieza'),
  'los tres perfiles se ofrecen con Turbo (3 a la vez) primero y se explica cada uno');
assert(convertView.includes("PROFILE_KEY, 'turbo3'")
  && convertView.includes("value === 'balanced' || value === 'turbo' ? value : 'turbo3'")
  && convertView.includes('a la vez (${state.completed}/${state.total} listos)')
  && convertView.includes('tarjeta de video (${backend.label})'),
  'Turbo (3 a la vez) es el default sin revertir la elección guardada, y la fila muestra el motor en uso');
assert(resourceProfile.includes("const TURBO_RESET_KEY = 'conversion.resourceProfile.turbo3Reset'")
  && resourceProfile.includes("const PARALLEL_CONVERSIONS")
  && resourceProfile.includes('function applyTurboReset()')
  && mainProcess.includes('applyTurboReset()')
  && mainProcess.includes('Se activó Turbo (3 a la vez)'),
  'al estrenar la versión se pasa a Turbo (3 a la vez) una sola vez y se avisa en el registro');
assert(convertBatch.includes('live.size < batchLimit()')
  && publicationService.includes('converting.size < conversionLimit()')
  && !publicationService.includes('convertingId'),
  'el lote y la cola arrancan cada conversión apenas hay lugar, sin esperar a la anterior');
assert(css.includes('.recent-strip::-webkit-scrollbar { display: none; }')
  && /\.recent-strip \{[^}]*scrollbar-width: none/.test(css)
  && /\.recent-strip \{[^}]*overflow-x: auto/.test(css),
  'Recientes se desplaza con las flechas, la rueda y el teclado, sin barra bajo la fila');
assert(css.includes('.recent-item { flex: 0 0 270px;')
  && css.includes('.recent-item { flex-basis: 285px; }')
  && css.includes('.recent-item { flex-basis: 290px; }')
  && css.includes('.recent-item { flex-basis: 300px; }'),
  'las tarjetas de Recientes miden lo mismo que las de proyecto y crecen igual que ellas');
assert(router.includes("const ACTIVE_TAB_KEY = 'freeframe.activeTab'")
  && remoteView.includes('currentAsset: currentAsset ?')
  && remoteView.includes('pendingScrollTop')
  && remoteView.includes('pendingSelectedEntryId')
  && remoteView.includes("focus({ preventScroll: true })"),
  'la recuperación conserva pestaña, ubicación, detalle, desplazamiento y foco');
assert(!shell.includes("trashButton.prepend(icon('trash'"),
  'Papelera no usa un icono que desplace su texto respecto de las otras herramientas');
assert(!shell.includes("icon('tools'"), 'Herramientas se presenta únicamente como texto');
assert(!remoteView.includes("icon('tools'"), 'ninguna vista vuelve a insertar el icono Herramientas');
assert(shell.includes("new CustomEvent('library:go-home')"),
  'el logo solicita volver a la raíz aunque Biblioteca ya esté activa');
assert(remoteView.includes("document.addEventListener('library:go-home'"),
  'Biblioteca restablece su navegación interna al pulsar el logo');
assert(css.includes('.tree-create-btn'), 'el botón contextual del árbol tiene estilo propio');
assert(html.indexOf('id="remote-upload-hint"') > html.indexOf('id="remote-detail"')
  && html.indexOf('id="remote-upload-hint"') < html.indexOf('id="remote-drop-overlay"')
  && /\.library-content-frame\s*\{[\s\S]*?flex-direction:\s*column;/.test(css)
  && /\.library-upload-hint\s*\{[\s\S]*?align-self:\s*stretch;[\s\S]*?width:\s*100%;/.test(css)
  && /\.library-upload-hint\s*\{[\s\S]*?margin:\s*10px 0 0;/.test(css)
  && !/\.library-upload-hint\s*\{[^}]*grid-column:/.test(css)
  && !remoteView.includes('gridNode.appendChild(uploadHint)'),
  'el aviso de arrastre ocupa el ancho real al pie del contenido y no el de las columnas de tarjetas');
assert(!css.includes('.entry-video .entry-body { padding-right: 45px; }'),
  'la tarjeta de video ya no reserva espacio vacío para el menú inferior');
assert(remoteView.includes("icon('dots-vertical', 'menu-dots-icon')"),
  'las tarjetas usan puntos verticales sólidos');
assert(remoteView.includes('info.appendChild(menuBtn)'),
  'el menú está junto al bloque de nombre y fecha');
assert(!remoteView.includes('card.appendChild(menuBtn)'),
  'el menú ya no está posicionado sobre la portada');
assert(/\.browser-grid\s*\{[\s\S]*?align-items:\s*start;/.test(css),
  'las filas de la cuadrícula no estiran las tarjetas más cortas');
assert(/\.tab-panel\.is-active\s*\{[\s\S]*?min-height:\s*0;[\s\S]*?overflow:\s*hidden;/.test(css),
  'cada vista limita su contenido y entrega el alto restante a su scroll interno');
assert(/\.browser-grid\s*\{[\s\S]*?grid-auto-rows:\s*max-content;[\s\S]*?overflow-y:\s*auto;/.test(css),
  'Biblioteca conserva la altura natural de las tarjetas y desplaza la cuadrícula');
assert(/\.browser-grid\s*\{[\s\S]*?grid-template-columns:\s*repeat\(auto-fill,\s*270px\);[\s\S]*?justify-content:\s*start;/.test(css)
  && /@media\s*\(min-width:\s*1500px\)\s*and\s*\(min-height:\s*850px\)[\s\S]*?gap:\s*22px;/.test(css)
  && /max-width:\s*1799px[\s\S]*?repeat\(auto-fill,\s*285px\)/.test(css)
  && /min-width:\s*1800px[\s\S]*?repeat\(auto-fill,\s*290px\)/.test(css)
  && /min-width:\s*2300px[\s\S]*?repeat\(auto-fill,\s*300px\)/.test(css),
  'la cuadrícula se alinea a la izquierda; normal mantiene 270px y maximizada usa tarjetas moderadas con 22px de separación');
assert(/\.record\s*\{[\s\S]*?flex:\s*0 0 auto;/.test(css)
  && /\.file-item\s*\{[\s\S]*?flex:\s*0 0 auto;/.test(css),
  'Historial y Convertir no comprimen filas cuando contienen muchos videos');
assert(/\.browser-grid\.is-empty\s*>\s*\.empty-hint\s*\{[\s\S]*?width:\s*100%;[\s\S]*?justify-self:\s*stretch;/.test(css),
  'el mensaje de carpeta vacía ocupa todo el ancho disponible');
assert(remoteView.includes("gridNode.classList.toggle('is-empty', isEmpty)"),
  'la carpeta vacía conserva la columna completa aunque también muestre el aviso de arrastre');
assert(!html.includes('id="remote-upload"') && !html.includes('id="remote-toolbar"')
  && remoteView.includes("{ label: 'Subir', run: uploadHere }"),
  'subir queda en arrastrar y soltar y en el menú contextual, sin botón ni segunda fila');
assert(html.indexOf('id="remote-breadcrumbs"') < html.indexOf('id="remote-view-controls"')
  && html.indexOf('id="remote-view-controls"') < html.indexOf('class="browser-actions"')
  && html.indexOf('class="browser-actions"') < html.indexOf('id="remote-summary"')
  && html.indexOf('id="remote-summary"') < html.indexOf('id="remote-new-folder"'),
  'el contador acompaña a las acciones y apariencia y orden quedan fuera de las migas');
assert(remoteView.includes("barNode.classList.toggle('is-root', view === 'root')")
  && remoteView.includes("barNode.classList.toggle('is-two-rows', view === 'folder')")
  && /\.browser-bar\.is-root\s*\{[^}]*"location controls actions"/.test(css)
  && /\.browser-bar\.is-two-rows\s*\{[^}]*"location actions"\s*"controls controls"/.test(css),
  'Mi biblioteca usa una sola línea y dentro de un proyecto los controles bajan bajo las migas');
assert(remoteView.includes("'recent-item recent-skeleton'") && remoteView.includes('SKELETON_CARDS')
  && !remoteView.includes('Cargando videos recientes'),
  'Recientes muestra tarjetas provisionales en vez de un texto de carga');
assert(remoteView.includes("'Mis proyectos'") && remoteView.includes("'count-badge'")
  && !remoteView.includes('report(`${projects.length}')
  && !remoteView.includes("report('Cargando…')"),
  'la raíz titula Mis proyectos con su contador y no muestra textos de carga');
assert(remoteView.includes("record(level, 'Biblioteca', text)")
  && remoteView.includes('setCounts(counts.join'),
  'los errores quedan en el registro y los contadores solo dentro de proyectos');
assert(/\.browser-grid\.size-small:not\(\.is-list\)\s*\{\s*grid-template-columns:\s*repeat\(auto-fill, 200px\)/.test(css)
  && /\.browser-grid\.size-large:not\(\.is-list\)\s*\{\s*grid-template-columns:\s*repeat\(auto-fill, 340px\)/.test(css)
  && css.includes('.browser-grid.titles-3:not(.is-list) .entry-name { -webkit-line-clamp: 3; }')
  && css.includes('.browser-grid.hide-info:not(.is-list)'),
  'Apariencia ofrece tamaños S/M/L, títulos de hasta 3 líneas y ocultar la información');
assert(css.includes('.browser-grid.hide-info:not(.is-list):not(.is-trash) .entry:not(.entry-skeleton) .entry-info {\n  position: absolute;')
  && css.includes('.browser-grid.hide-info:not(.is-list):not(.is-trash) .entry:not(.entry-skeleton) .entry-meta { display: none; }')
  && css.includes('.browser-grid.hide-info:not(.is-list):not(.is-trash) .entry:hover .entry-menu-btn'),
  'sin información el nombre queda sobre la portada y el menú solo aparece al pasar el mouse');
assert(remoteView.includes('function projectMeta(project: ProjectSummary)')
  && remoteView.includes('meta: projectMeta(project)'),
  'las tarjetas de proyecto muestran videos y tamaño como en la web');
const sidebarHtml = html.slice(html.indexOf('id="remote-sidebar"'), html.indexOf('id="remote-main"'));
assert(sidebarHtml.includes('id="remote-storage"') && sidebarHtml.indexOf('id="remote-tree"') < sidebarHtml.indexOf('id="remote-storage"'),
  'el uso de almacenamiento vive al pie de la barra lateral y se oculta con ella');
assert(remoteView.includes('void refreshStorage();') && remoteView.includes('resetStorage();')
  && remoteView.includes('void refreshStorage({ force: true });'),
  'el uso se lee al abrir la biblioteca, al actualizar y tras subir, y se oculta al cerrar sesión');
assert(/\.theme-options\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2,/.test(css)
  && /\.account-menu\s*\{\s*width:\s*218px;/.test(css),
  'el selector Claro/Oscuro no reserva una tercera opción ni ensancha el menú');

assert(html.includes('class="view-heading">Convertir</h1>'), 'la vista Convertir tiene un título visible');
assert(/\.view-heading\s*\{[\s\S]*?text-transform:\s*uppercase;/.test(css),
  'los títulos se presentan visualmente en mayúsculas');
assert(html.includes('id="remote-title"'), 'Biblioteca tiene un título dinámico propio');
assert(remoteView.includes("titleNode.hidden = view !== 'root'"),
  'las rutas reemplazan el título duplicado fuera de la raíz');
assert(remoteView.includes("buildEditableAssetField(asset, 'name'"),
  'el título del video se edita con guardado automático');
assert(remoteView.includes("maxLength: 128"), 'el título limita y cuenta 128 caracteres');
assert(remoteView.includes("maxLength: 5000"), 'la descripción admite y cuenta 5000 caracteres');
assert(remoteView.includes("'Detalles del video'"), 'el detalle muestra su bloque Vimeo');
assert(remoteView.includes("file.file_size_bytes") && remoteView.includes("file.mime_type")
  && remoteView.includes("file.fps"), 'el detalle usa metadatos reales del archivo');
assert(css.includes('grid-template-columns: minmax(0, 1fr) auto'),
  'la cabecera mantiene columnas estables al entrar en carpetas');
assert(html.includes('class="library-browser-header"'),
  'Biblioteca agrupa su cabecera en un bloque compacto');
assert(/\.breadcrumbs\s*\{[\s\S]*?flex:\s*1 1 auto;/.test(css),
  'las migas ocupan el espacio disponible sin desplazar las acciones');
assert(/\.library-browser-header\s*\{[\s\S]*?flex:\s*0 0 auto;/.test(css),
  'la cabecera no consume el espacio reservado a tarjetas o detalle');
assert(!remoteView.includes("classList.add('is-click-hidden')")
  && !css.includes('.library-sidebar-toggle.is-expanded.is-click-hidden'),
  'el control lateral puede abrir y cerrar inmediatamente sin esperar pointerleave');
assert(remoteView.includes("titleNode.textContent = locationTitle()"),
  'el título de Biblioteca sigue la ubicación actual');
assert(remoteView.includes("if (view === 'root' && trail.length === 0)")
  && remoteView.includes('breadcrumbsNode.hidden = true;'),
  'la miga Mi biblioteca desaparece en la raíz');
assert.strictEqual((html.match(/id="remote-sidebar-toggle"/g) || []).length, 1,
  'existe un único control de la barra lateral');
assert(!html.includes('id="remote-sidebar-close"'), 'no queda un segundo control dentro de la barra');
assert(remoteView.includes("document.createElement('video')"), 'el detalle renderiza un reproductor real');
assert(remoteView.includes('window.api.freeframe.assetStream(assetId, selected?.id ?? null)'),
  'el reproductor solicita el proxy HLS autenticado de la versión elegida');
assert(remoteView.includes('const previewedVersions = new Map<string, string>()')
  && /run: \(\) => \{\s*if \(isShown \|\| !isReadyVersion\(version\)\) return;\s*previewedVersions\.set\(asset\.id, versionId\);[\s\S]*?\}/.test(remoteView),
  'elegir una versión solo cambia la previsualización local');
assert(!/run: \(\) => \{\s*if \(isShown(?:(?!\n {8}\}\n)[\s\S])*publishVersion/.test(remoteView),
  'elegir una versión en el menú nunca publica');
assert(/confirmDialog\(\{[\s\S]*?\}\);\s*if \(!confirmed\) return;[\s\S]*?window\.api\.freeframe\.publishVersion\(asset\.id, versionId\)/.test(remoteView)
  && remoteView.includes('label: `Publicar ${versionTag(shown)}`')
  && remoteView.includes("entries.push({ separator: true }"),
  'publicar es una opción aparte, al final del menú y confirmada');
// Versiones al estilo de Vimeo: un "v3 ▾" discreto junto a Actualizar, sin
// la sección grande ni los textos explicativos del panel lateral.
assert(!remoteView.includes('buildVersionSection')
  && !remoteView.includes('Esta es la versión que muestra el enlace compartido')
  && !remoteView.includes('Elegir una versión solo la muestra aquí')
  && remoteView.includes("button.id = 'remote-version-menu'")
  && remoteView.includes('actionsHost.insertBefore(versionMenu,')
  && remoteView.includes('if (listed.length < 2) {')
  && remoteView.includes("dotLabel: version.is_published ? 'Publicada' : undefined")
  && remoteView.includes('disabled: !isReadyVersion(version)'),
  'las versiones se eligen desde un botón pequeño vN junto a Actualizar');
assert(fs.readFileSync(path.join(root, 'src/renderer/core/floating-menu.ts'), 'utf8').includes("isChoice ? 'menuitemradio' : 'menuitem'"),
  'el menú marca la versión que se ve como elección, accesible');
assert(!css.includes('max-height: calc(100vh - 370px)'),
  'el reproductor no puede colapsar por un cálculo negativo de altura');
assert(/\.detail-content\s*\{[\s\S]*?width:\s*min\(100%,\s*900px\);/.test(css)
  && !/\.detail-content\s*\{[\s\S]*?(?:width|max-width):[^;]*100vh/.test(css),
  'el reproductor conserva el ancho normal sin depender de la altura de la ventana');
assert(/\.detail-cover video\s*\{[\s\S]*?object-fit:\s*contain;/.test(css),
  'el reproductor siempre muestra el cuadro completo sin recortarlo');
assert(/\.detail-cover\s*\{[\s\S]*?aspect-ratio:\s*16\s*\/\s*9;[\s\S]*?min-height:\s*180px;/.test(css)
  && !remoteView.includes('cover.style.aspectRatio'),
  'el marco del reproductor no depende de metadatos remotos inválidos');
assert(!remoteView.includes('Cargando video…')
  && remoteView.includes('onError: (failure) => showPlayerError(failure.message)'),
  'la vista solo superpone errores reales del reproductor');
assert(/\.detail-media-stage\s*\{[\s\S]*?flex:\s*0 0 auto;/.test(css)
  && /\.detail-information\s*\{[^}]*flex:\s*0 0 auto;/.test(css),
  'el contenido largo no puede encoger el reproductor');
assert(remoteView.includes('scroll.scrollTop = restoredScroll || 0')
  && remoteView.includes('detailNode.scrollTop = 0'),
  'el detalle comienza arriba normalmente y recupera su posición tras reiniciar el renderer');
assert(remoteView.includes("const scroll = el('div', 'detail-scroll')")
  && remoteView.includes('detailNode.replaceChildren(scroll, rail)'),
  'el viewport de scroll ocupa el carril completo antes del panel fijo');
assert(/\.detail-view\s*\{[^}]*grid-template-columns:[^;]+;[^}]*gap:\s*0;/.test(css)
  && /\.detail-scroll\s*\{[^}]*overflow-y:\s*auto;/.test(css),
  'el scrollbar queda en el límite izquierdo del panel derecho');
assert(/body\s*\{[\s\S]*?width:\s*100dvw;[\s\S]*?height:\s*100dvh;[\s\S]*?padding:\s*0;/.test(css)
  && /\.container\s*\{[\s\S]*?border:\s*0;[\s\S]*?border-radius:\s*0;[\s\S]*?box-shadow:\s*none;/.test(css),
  'la aplicación ocupa todo el viewport sin marco exterior');
assert(/\.browser-grid\.is-list \.entry\s*\{[^}]*flex:\s*0 0 auto;[^}]*min-height:\s*78px;/.test(css)
  && /\.browser-grid\.is-list \.entry-cover\s*\{[^}]*width:\s*136px;[^}]*aspect-ratio:\s*16 \/ 9;[^}]*flex:\s*0 0 auto;/.test(css)
  && /\.entry-cover img\s*\{[^}]*object-fit:\s*cover;[^}]*object-position:\s*center;/.test(css),
  'la vista de lista restaura la portada 16:9 y reduce solo el espacio interior');
assert(remoteView.includes('const created = response.data')
  && remoteView.includes('await jumpToFolder(owner, path)'),
  'al crear una carpeta la biblioteca navega inmediatamente al nuevo destino');
assert(remoteView.includes("const favoriteTreeKey = `favorite-tree:folder:${item.id}`")
  && remoteView.includes('onCreateChild: () => createFolderAt(owner, item.id'),
  'las carpetas favoritas conservan la creación directa de carpetas hijas');
assert(!remoteView.includes('crumb-current-group')
  && !remoteView.includes('crumb-favorite')
  && html.includes('id="remote-folder-menu"')
  && remoteView.includes('favoriteAction(folder')
  && remoteView.includes("label: 'Actualizar', icon: 'refresh', run: refreshCurrentView")
  && remoteView.includes("label: 'Eliminar carpeta'")
  && remoteView.includes('goToCrumb(Math.max(-1, trail.length - 2))'),
  'la carpeta actual gestiona favorito, actualización y eliminación desde el menú del encabezado');
assert(html.includes('class="library-content-frame"')
  && html.indexOf('id="remote-drop-overlay"') > html.indexOf('class="library-content-frame"')
  && remoteView.includes(".tree-row[data-internal-project-id]")
  && remoteView.includes("tree.classList.add('external-drop-active')"),
  'el overlay se limita al contenido y el árbol lateral acepta archivos externos');
assert(remoteView.includes("'tree-section-title is-projects', 'Proyectos'")
  && remoteView.includes("twisty.appendChild(icon('chevron-right'))"),
  'la barra separa Favoritos de Proyectos y usa chevrones SVG');
assert(remoteView.includes("row.style.setProperty('--tree-depth', String(depth))")
  && /\.tree-row\s*\{[^}]*padding-left:\s*calc\(var\(--tree-depth,\s*0\) \* 14px\)/.test(css),
  'cada nivel de subcarpetas recibe una sangría progresiva estable');
assert(/\.tree-row::after\s*\{[^}]*left:\s*calc\(24px \+ var\(--tree-depth,\s*0\) \* 14px\);[^}]*height:\s*1px;/.test(css),
  'cada carpeta queda separada por una línea fina alineada con su profundidad');
assert(remoteView.includes('if (hasChildren) void onToggle();')
  && remoteView.includes('void onOpen();'),
  'un clic en el nombre alterna el árbol y navega a la carpeta');
assert(/\.tree-create-btn\s*\{[^}]*opacity:\s*0;[^}]*pointer-events:\s*none;/.test(css)
  && css.includes('.tree-row:hover .tree-create-btn')
  && css.includes('.tree-row-action.is-favorite .tree-star'),
  'el botón de carpeta aparece solo por interacción y reemplaza la estrella sin mover la fila');
assert(!remoteView.includes("favoriteAction('asset'")
  && !remoteView.includes("favoriteAction('project'")
  && remoteView.includes('favorite: false'),
  'videos y proyectos no ofrecen ni muestran favoritos');
assert(folderStyleDialog.includes("'--folder-surface': base")
  && folderStyleDialog.includes('relativeLuminance(base) > 0.58')
  && folderStyleDialog.includes("'--folder-icon': light ?"),
  'el color elegido se conserva exactamente y adapta contraste para tonos claros');
assert(remoteView.includes("const titleRow = el('span', 'entry-title-row')")
  && !remoteView.includes("const star = el('span', 'entry-star')"),
  'las tarjetas de Proyectos no repiten la estrella reservada a Favoritos');
assert(remoteView.includes("const railActions = el('div', 'detail-rail-actions')")
  && /\.detail-rail-actions\s*\{[^}]*grid-template-columns:\s*repeat\(2/.test(css),
  'Nueva versión y Abrir en FreeFrame comparten una fila dentro del ancho actual');
assert(remoteView.includes("form.className = 'detail-share-form'")
  && remoteView.includes("shareField('Permiso', permission)")
  && remoteView.includes("const options = el('div', 'detail-share-options')")
  && /\.detail-share-controls\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/.test(css)
  && remoteView.includes("const control = el('span', 'detail-share-switch')")
  && /\.detail-share-switch\s*\{[^}]*border-radius:\s*999px;/.test(css),
  'el enlace público presenta cada campo en su línea e interruptores accesibles');
assert(/\.detail-view\s*\{[^}]*minmax\(350px,\s*390px\)/.test(css)
  && /@media\s*\(min-width:\s*1500px\)\s*and\s*\(min-height:\s*850px\)[\s\S]*?minmax\(420px,\s*460px\)/.test(css),
  'el panel lateral aprovecha mejor el ancho normal y maximizado');
assert(remoteView.includes("const versionBtn = el('button', 'detail-action')")
  && !remoteView.includes("const versionBtn = el('button', 'detail-action detail-action-primary')")
  && remoteView.includes("const copyBtn = el('button', 'mini-btn detail-copy-btn')")
  && /\.detail-copy-btn\s*\{[^}]*background:\s*var\(--surface\);/.test(css),
  'Nueva versión y Copiar usan botones blancos coherentes');
assert(remoteView.includes("refreshBtn.hidden = view === 'folder' && Boolean(currentFolderId)")
  && remoteView.includes("label: 'Actualizar', icon: 'refresh', run: refreshCurrentView"),
  'las carpetas muestran Actualizar solo dentro del menú de tres puntos');
assert.deepStrictEqual(cssGraph.files.map((file) => path.basename(file)),
  ['app.css', 'base.css', 'library.css', 'video-detail.css', 'library-responsive.css',
    'account.css', 'convert.css', 'components.css', 'activity-panel.css'],
  'el manifiesto CSS conserva un orden único y explícito');
for (const sourceFile of cssGraph.files) {
  const relative = path.relative(path.join(root, 'src'), sourceFile);
  assert(fs.existsSync(path.join(root, 'dist', relative)), `el build copia ${relative}`);
}
assert(/\.recent-card:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--surface-2\);[^}]*box-shadow:\s*none;/.test(css),
  'al pasar el cursor por Recientes no se pinta de azul: el texto sigue legible');
assert(publicationService.includes('freeframeService.pauseAll()')
  && !publicationService.includes('freeframeService.cancelAll()')
  && freeframeService.includes('control.paused = true;')
  && freeframeService.includes("error.message === 'paused' || control.paused"),
  'cerrar la app pausa las subidas: al reabrir continúan en vez de empezar de cero');
assert(publicationService.includes('void freeframeService.discardVersion(job.versionId)')
  && publicationService.includes("job.phase === 'error' && job.versionId")
  && freeframeService.includes('const outcome = await api.discardIngest(versionId);'),
  'cancelar un trabajo pausado o quitar uno fallido descarta su versión y sus archivos en el servidor');
// --- Sin sesión la app abre en la pantalla de acceso ---------------------
{
  const accountView = fs.readFileSync(path.join(root, 'src/renderer/features/freeframe/library/account.ts'), 'utf8');
  const lifecycleView = fs.readFileSync(path.join(root, 'src/renderer/features/freeframe/library/lifecycle.ts'), 'utf8');
  assert(html.includes('id="ff-login-screen"') && html.includes('class="login-laptop"')
    && !html.includes('ff-login-modal') && !html.includes('ff-server-url') && !html.includes('ff-login-close'),
    'el acceso es una pantalla propia, sin modal ni campo de servidor');
  assert(!html.includes('login-screen-art') && !html.includes('login-screen-brand'),
    'el acceso es solo el formulario: sin panel lateral ni logo repetido');
  assert(!/google|github|olvidaste|regístrate|registrarse/i.test(html.slice(html.indexOf('ff-login-screen'), html.indexOf('remote-workspace'))),
    'la pantalla de acceso solo pide correo y contraseña');
  assert(accountView.includes("document.body.classList.toggle('is-signed-out', show)")
    && accountView.includes('workspaceNode.hidden = show')
    && lifecycleView.includes('showLoginScreen(true)')
    && !lifecycleView.includes('Conéctate a FreeFrame para ver tu biblioteca.'),
    'sin sesión se muestra el acceso en lugar del aviso vacío');
  assert(css.includes('body.is-signed-out #global-search')
    && css.includes('body.is-signed-out #ff-account-bar')
    && css.includes('body.is-signed-out #tools-trash'),
    'sin sesión se ocultan buscador, cuenta y papelera; Convertir y Logs siguen');
  assert(freeframeService.includes('async function login(email: string, password: string)')
    && freeframeService.includes('api.validateServerUrl(configured.apiUrl)')
    && freeframeService.includes("throw new Error('Configura el servidor en Herramientas para iniciar sesión.')")
    && !accountView.includes('baseUrl'),
    'el login usa solo el servidor configurado en Herramientas; el formulario no pide dirección');
  // Servidor configurable: nada de dominios de fábrica en el código.
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
  const leaking = walk(path.join(root, 'src')).filter((file) => fs.readFileSync(file, 'utf8').includes('example.test'));
  assert.deepStrictEqual(leaking, [], 'el código no trae ningún servidor de fábrica');
  assert(!fs.existsSync(path.join(root, 'src/main/core/config.ts')),
    'ya no existe la configuración con URLs fijas');
  assert(html.includes('id="tools-server"') && html.includes('Configurar servidor')
    && html.includes('id="ff-login-server-hint"')
    && html.includes('Configura el servidor en Herramientas para iniciar sesión.')
    && !css.includes('body.is-signed-out #tools-server'),
    'Herramientas ofrece configurar el servidor, también sin sesión');
  assert(accountView.includes('const missing = server === null;')
    && accountView.includes('loginServerHint.hidden = !missing;')
    && accountView.includes('loginBtn.disabled = missing;')
    && accountView.includes("confirmLabel: 'Probar y guardar'")
    && accountView.includes('window.api.freeframe.configureServer(text)'),
    'sin servidor el formulario queda inactivo con un aviso breve; con servidor, ninguno');
  assert(freeframeService.includes('const probed = await api.probeServer(address);'),
    'antes de guardar se comprueba que la dirección sea un servidor de FreeFrame');
}

assert(freeframeService.includes('ensurePublicAssetShare'),
  'toda subida completada intenta reutilizar o crear su enlace público');
assert(remoteView.includes("item.kind === 'file'"),
  'el overlay exige elementos de archivo reales y no solo el tipo Files');
assert(remoteView.includes('para publicarlos`'), 'el overlay usa el texto final solicitado');
assert(html.includes("connect-src 'self' https:"), 'la CSP permite obtener el stream HTTPS');
assert(html.includes("media-src 'self' https: blob:"), 'la CSP permite reproducir medios HTTPS');
assert(!/id="remote-sidebar-toggle"[^>]*class="[^"]*icon-btn/.test(html),
  'el control lateral no hereda el botón circular genérico');
assert(/\.library-sidebar-toggle\s*\{[\s\S]*?border:\s*0;[\s\S]*?background:\s*transparent;/.test(css),
  'el control lateral muestra solo el icono, sin círculo ni fondo');
assert(css.includes('stroke-width: 2.25'), 'el icono lateral usa un trazo oscuro más marcado');
for (const obsolete of ['.shell-action-icon', '.logs-test-status', '.account-bar {',
  '.detail-head .entry-menu', '.browser-actions > .entry-menu', '.folder-tone-gray', '.library-toolbar', '.seg-btn']) {
  assert(!css.includes(obsolete), `el CSS ya no conserva la regla obsoleta ${obsolete}`);
}
assert(css.includes('.video-details-heading') && css.includes('font-size: 1.24rem'),
  'Detalles del video tiene mayor jerarquía visual');
assert(remoteView.includes("'Miniatura'") && remoteView.includes("'Archivo'"),
  'miniatura y archivo ocupan secciones independientes');
assert(remoteView.includes("'Formato de video'") && remoteView.includes("'FPS codificado'")
  && remoteView.includes("'Subido el'"), 'el archivo muestra filas Vimeo basadas en metadatos reales');
assert(remoteView.includes("if (!value) return;"),
  'el bloque Archivo omite filas que FreeFrame no puede completar');
assert(!remoteView.includes("addFileFact('Formato de audio'"),
  'el detalle no inventa un formato de audio no recibido');
assert(remoteView.includes('openThumbnailDialog(asset.name, streamUrl)'),
  'la miniatura abre el selector de fotograma o imagen');
assert(remoteView.includes('window.api.freeframe.uploadThumbnail(asset.id, selection)'),
  'la miniatura se procesa mediante el puente seguro del proceso principal');
assert(remoteView.includes('window.api.freeframe.thumbnailHistory(asset.id)')
  && remoteView.includes('window.api.freeframe.activateThumbnail(asset.id, item.id)'),
  'el detalle lista y reactiva miniaturas anteriores');
assert(remoteView.includes("thumbnailChoices.appendChild(addThumbnail)"),
  'Agregar aparece antes de la miniatura actual y del historial');
assert(thumbnailDialog.includes("'Seleccionar del video'") && thumbnailDialog.includes("'Subir imagen'"),
  'el modal de miniatura muestra las dos pestañas solicitadas');
assert(thumbnailDialog.includes('uploadTab.addEventListener')
  && thumbnailDialog.includes('window.api.files.pickImage()'),
  'Subir imagen cambia de pestaña y abre el explorador de archivos');
assert(thumbnailDialog.includes("uploadPanel.addEventListener('drop'")
  && thumbnailDialog.includes('window.api.files.pathsFromDrop'),
  'Subir imagen también acepta imágenes arrastradas sin iniciar una carga de video');
assert(thumbnailDialog.includes("setAttribute('role', 'tab')")
  && thumbnailDialog.includes("setAttribute('role', 'tabpanel')")
  && css.includes('.thumbnail-panel[hidden] { display: none; }'),
  'las pestañas de miniatura exponen y alternan paneles accesibles sin superponerse');
assert(/\.thumbnail-tabs\s*\{[^}]*grid-template-columns:\s*repeat\(2/.test(css)
  && /\.thumbnail-tab\[aria-selected="true"\][^{]*\{[^}]*background:\s*var\(--surface\)/.test(css),
  'las dos opciones de miniatura se presentan como pestañas visibles y equivalentes');
assert(remoteView.includes("title: 'Mover a…'") && remoteView.includes('fixedProject:')
  && remoteView.includes("confirmLabel: 'Mover aquí'"),
  'Mover usa el explorador visual limitado al proyecto actual');
assert(remoteView.includes("const INTERNAL_DRAG_TYPE = 'application/x-freeframe-library-entry'"),
  'el arrastre interno usa un tipo propio y no se confunde con archivos externos');
assert(remoteView.includes('setCompactDragImage(card, internalDrag, event.dataTransfer)')
  && remoteView.includes('transfer.setDragImage(ghost, 18, 18)')
  && remoteView.includes('removeInternalDragGhost()')
  && /\.library-drag-ghost\s*\{[^}]*width:\s*152px;[^}]*height:\s*58px;/.test(css)
  && /\.library-drag-ghost-preview\s*\{[^}]*width:\s*72px;[^}]*aspect-ratio:\s*16\s*\/\s*9;/.test(css),
  'el arrastre interno usa y limpia una miniatura compacta, no la tarjeta completa');
assert(remoteView.includes("root.classList.add('internal-drop-target')"),
  'la raíz del proyecto acepta movimientos desde las migas de pan');
assert(remoteView.includes('expandTargetKey === key') && remoteView.includes('}, 650);'),
  'el árbol expande destinos estables tras una pausa sin reiniciar continuamente el temporizador');
assert(css.includes('.detail-scroll') && css.includes('overflow-y: auto;')
  && css.includes('.detail-rail') && css.includes('position: sticky;'),
  'solo la columna izquierda desplaza contenido y el panel derecho permanece fijo');
assert(html.indexOf('id="remote-breadcrumbs"') < html.indexOf('class="browser-actions"'),
  'las migas y acciones comparten la misma barra horizontal');
assert(remoteView.includes('async function reloadProjectTree')
  && remoteView.includes("if (isOpen && !nodes) void ensureFolderTree(project.id).then(() => renderTree())"),
  'un árbol expandido se recarga tras mutaciones y nunca queda detenido en Cargando');
assert((remoteView.match(/await reloadProjectTree\(/g) || []).length >= 9,
  'crear, renombrar, mover, eliminar y restaurar carpetas o videos recargan el árbol');
assert(html.includes('id="activity-panel"') && css.includes('.activity-panel')
  && remoteView.includes('preflightFiles(paths, { projectId: ownerId, folderId: ownerFolderId })'),
  'las cargas múltiples usan preflight y muestran un panel de actividad global');
assert(html.includes('id="global-search-input"') && html.includes('role="listbox"')
  && app.includes('globalSearch.init()') && css.includes('.global-search-results'),
  'la barra superior incluye un buscador global accesible con resultados desplegables');
assert(dropdowns.includes('export function openDropdown')
  && dropdowns.includes('export function closeAllDropdowns')
  && shell.includes("registerDropdown('tools'")
  && remoteView.includes("registerDropdown('account'")
  && globalSearch.includes("registerDropdown('global-search'")
  && floatingMenu.includes("registerDropdown('floating-menu'"),
  'Herramientas, cuenta, búsqueda, tres puntos y elipsis comparten exclusión global');
assert(floatingMenu.includes('export function attachContextMenu')
  && floatingMenu.includes('withIcons: boolean')
  && floatingMenu.includes("event.key !== 'ContextMenu'")
  && remoteView.includes('attachContextMenu(card, () => actions')
  && remoteView.includes("attachContextMenu(gridNode, () =>"),
  'videos, carpetas y fondo comparten un menú contextual accesible y sin iconos');
assert(remoteView.includes("'Más reciente' : 'Más antiguo'") && remoteView.includes("'A–Z' : 'Z–A'")
  && remoteView.includes('async function refreshCurrentView()')
  && remoteView.includes("{ label: 'Crear proyecto', run: createProject }")
  && remoteView.includes('async function createFolderHere()')
  && remoteView.includes('async function uploadHere()'),
  'los filtros describen su orden y los menús contextuales reutilizan los controladores de la barra');
assert(folderStyleDialog.includes('`Estilo - ${name}`')
  && !folderStyleDialog.includes("el('strong', null, name)")
  && /\.folder-style-dialog\s*\{[^}]*width:\s*min\(410px[^}]*max-height:\s*min\(475px/.test(css)
  && /\.folder-style-preview\s*\{[^}]*min-height:\s*126px/.test(css),
  'el modal de estilo conserva su ancho y amplía la vista previa de la carpeta');
assert(/\.detail-rail\s*\{[^}]*overflow-y:\s*auto;[^}]*overscroll-behavior:\s*contain;[^}]*scrollbar-gutter:\s*stable;/.test(css),
  'el panel lateral del video tiene scroll independiente y estable');
assert(html.includes('Buscar videos, carpetas y proyectos')
  && globalSearch.includes("result.kind === 'video' ? 'play' : 'folder'")
  && remoteView.includes("if (result.kind === 'project')")
  && remoteView.includes("if (result.kind === 'folder')"),
  'la búsqueda global incluye proyectos, carpetas y videos');
assert(globalSearch.includes("input.value = '';\n  clearBtn.hidden = true;")
  && globalSearch.includes('results = [];\n  clear(resultsNode);')
  && !globalSearch.includes('input.value = result.name;'),
  'abrir un resultado limpia la consulta y deja el buscador listo para otra búsqueda');
assert(globalSearch.includes("if (!(event.target instanceof Node) || !root.contains(event.target)) close();")
  && /function close\([^)]*\): void \{[^}]*dropdownClosed\('global-search'\);[^}]*\}/s.test(globalSearch)
  && !/function close\([^)]*\): void \{[^}]*input\.value\s*=/s.test(globalSearch),
  'cerrar el desplegable sin elegir un destino conserva el texto escrito');
assert(globalSearch.includes('generation += 1;')
  && globalSearch.includes('if (request !== generation || input.value.trim() !== query) return;')
  && globalSearch.includes("else if (event.key === 'Enter' && activeIndex >= 0"),
  'clic y teclado comparten selección y una búsqueda tardía no puede reabrir el desplegable');
assert(css.includes('bottom: 18px') && css.includes('border-radius: 12px')
  && html.lastIndexOf('id="activity-panel"') > html.indexOf('\n    </div>\n\n    <aside class="activity-panel"'),
  'el panel de actividad flota separado del marco principal');
assert(html.includes('id="remote-sidebar-new-project"') && css.includes('.library-sidebar-create')
  && css.includes('.library-sidebar-head:hover .library-sidebar-create'),
  'la cabecera lateral ofrece crear proyectos al pasar el cursor o enfocar');
assert(!remoteView.includes('archivos recibidos') && !remoteView.includes('Preparando…'),
  'Mi biblioteca deja el progreso de cargas exclusivamente al panel global');
assert(queueView.includes('window.api.publications.enqueue(inputs)')
  && !queueView.includes('window.api.convert.run')
  && !queueView.includes('allowDuplicateName'),
  'la cola renderer delega el flujo durable y no bloquea nombres repetidos');
assert(!html.includes('HISTORIAL DE CONVERSIONES Y SUBIDAS')
  && !html.includes('data-history-filter'),
  'el shell ya no monta los filtros de Historial');
assert(html.includes('Cola de subidas a FreeFrame')
  && css.includes('.activity-toggle.is-expanded .ui-icon')
  && css.includes('transform:rotate(180deg)'),
  'la cola arranca con el título de subidas y rota un único icono de expansión');
assert(activityPanelView.includes("'Descargas desde FreeFrame'")
  && activityPanelView.includes("'Cola de FreeFrame'")
  && activityPanelView.includes("'Cola de subidas a FreeFrame'")
  && activityPanelView.includes('downloadRows === visible.length'),
  'el título del panel distingue descargas, subidas y la mezcla de ambas');
assert(html.includes('id="activity-cancel-all"')
  && activityPanelView.includes("icon('chevron-up')")
  && activityPanelView.includes('cancelAllPublications()')
  && activityPanelView.includes('window.api.convert.cancelAll()'),
  'la cola usa un chevron centrado y cancela también conversiones independientes recuperadas');
assert(activityPanelView.includes('window.api.freeframe.onDownloadChanged(updateDownload)')
  && activityPanelView.includes('downloads.map((job)')
  && activityPanelView.includes("downloading: 'Descargando'")
  && activityPanelView.includes("queued: 'En cola'")
  && activityPanelView.includes('cancelDownloadRow(job.id, job.label)')
  && activityPanelView.includes("'¿Cancelar la descarga?'")
  && activityPanelView.includes("'Cancelar descarga'")
  && activityPanelView.includes("'¿Quitar de la cola?'")
  && activityPanelView.includes('window.api.freeframe.downloadCancel(downloadId)')
  && activityPanelView.includes('window.api.freeframe.downloadCancelAll()')
  && activityPanelView.includes('expanded = true;')
  && !activityPanelView.includes('activeDownload'),
  'la cola lista varias descargas, cancela cada fila por su id y se abre sola al encolar');
assert(remoteView.includes('downloadStart(asset.id, chosen, asset.name)')
  && remoteView.includes("title: 'No se pudo añadir a la cola'")
  && downloadService.includes("phase: 'queued'")
  && downloadService.includes('queue.push(job)')
  && downloadService.includes('function pump()')
  && downloadService.includes('const MAX_DOWNLOADS = 3;')
  && downloadService.includes('running.size < MAX_DOWNLOADS')
  && downloadService.includes('const assembly = createSlots(1);')
  && downloadService.includes('Ya hay una descarga en la cola que guardará en ese archivo')
  && !downloadService.includes('Ya hay una descarga en curso'),
  'cada descarga se encola con su destino propio y la cola avanza de una en una');
assert(html.includes('id="activity-resume-all"')
  && activityPanelView.includes('resumeAllPublications()')
  && css.includes('.activity-resume-all')
  && css.includes('max-height:min(620px, calc(100dvh - 104px))')
  && css.includes('scrollbar-gutter:stable'),
  'la cola ofrece Reanudar, espacio útil y scroll estable');
assert(html.includes('id="update-badge"')
  && html.includes('id="update-badge-text"')
  && html.includes('id="update-badge-open"')
  && updateBadgeView.includes('text.textContent = `v${available}`;')
  && html.includes('id="update-badge-open">Actualizar</button>')
  && updateBadgeView.includes('window.api.updates.onChanged(paint)')
  && updateBadgeView.includes('window.api.updates.status()')
  && updateBadgeView.includes('window.api.updates.open()')
  && app.includes('updateBadge.init()')
  && !/\.update-badge-text\s*\{\s*display:\s*none/.test(css)
  && !css.includes('.shell-action, .update-badge-text')
  && css.includes('.update-badge { display:flex; flex:none;')
  && css.includes('.app-brand > span:last-child { min-width: 0; overflow: hidden; text-overflow: ellipsis;'),
  'la insignia corta «vX · Actualizar» vive junto al logo, se refresca sola y nunca se encoge: cede el nombre de la marca');
assert(mainProcess.includes("require('./features/updates/updates.ipc').sendSnapshot()")
  && mainProcess.includes("require('./features/updates/updates.ipc').stop()"),
  'el aviso de versión se empuja al cargar la ventana y su temporizador se detiene al salir');
assert(html.includes('data-theme-choice="light"') && html.includes('data-theme-choice="dark"')
  && !html.includes('data-theme-choice="system"') && app.includes('theme.init()')
  && themeView.includes("window.api.preferences.get(KEY, 'light')")
  && !themeView.includes('window.matchMedia')
  && themeView.includes("window.api.preferences.set(KEY, next)")
  && css.includes(":root[data-theme='dark']"),
  'el menú de cuenta controla un tema claro u oscuro persistente y claro por defecto');
assert(css.includes('place-items:center') && css.includes('stroke-width:2.8'),
  'el control de expansión centra y refuerza visualmente su único chevron');
assert(css.includes('.global-search-icon .ui-icon') && css.includes('stroke-width:2.6')
  && html.includes('class="mini-btn" id="remote-new-project"'),
  'la lupa es visible y + Proyecto conserva el botón blanco');
assert(remoteView.includes("const hiddenIndexes = trail.map")
  && remoteView.includes("'crumb-ellipsis'")
  && remoteView.includes('new ResizeObserver'),
  'las rutas largas colapsan sus tramos intermedios y se recalculan al cambiar de tamaño');
assert(css.includes('text-transform: uppercase') && css.includes('.crumb-ellipsis'),
  'los breadcrumbs usan mayúsculas y una elipsis navegable');
assert(remoteView.includes("const favoriteTreeKey = `favorite-tree:folder:${item.id}`")
  && remoteView.includes('renderTreeFolders(project, children'),
  'las carpetas favoritas se pueden desplegar y contraer');
assert(css.includes('width: 252px') && css.includes('max-width: 252px')
  && css.includes('.tree-text') && css.includes('text-overflow: ellipsis'),
  'los nombres largos no ensanchan la barra lateral y conservan la estrella visible');
assert(css.includes('.activity-control-outline')
  && css.includes('.activity-control-destructive')
  && css.includes('.activity-cancel-all'),
  'los controles de la cola tienen variantes outline y destructiva coherentes');
assert(remoteView.includes("? 'Esta carpeta está vacía.'"),
  'la carpeta vacía no repite la instrucción para soltar videos');
assert(remoteView.includes('hour: \'2-digit\'') && remoteView.includes('minute: \'2-digit\''),
  'las tarjetas remotas muestran fecha y hora con una misma tipografía');
assert(!remoteView.includes("'Configurar'"), 'el enlace se administra directamente sin un botón Configurar');
assert(remoteView.includes('freeframe.shareSuppressed:')
  && freeframeService.includes('freeframe.shareSuppressed:'),
  'eliminar un enlace impide que una nueva versión lo regenere hasta una creación manual');
assert(!remoteView.includes("el('div', 'version-row')"), 'el detalle ya no repite una lista final de versiones');
assert(css.includes('.video-file-fact dt') && css.includes('font-weight: 800;')
  && css.includes('.video-file-fact dd') && css.includes('font-weight: 400;'),
  'Archivo presenta etiquetas fuertes y valores normales sin separadores');
assert(/\.detail-description-input\s*\{[\s\S]*?height:\s*42px;[\s\S]*?resize:\s*none;/.test(css)
  && css.includes('.detail-description-input:focus { height: 86px;'),
  'la descripción se expande solo mientras se edita');
assert(css.includes('.detail-description-input + .detail-edit-foot .detail-character-count { opacity: 0;')
  && css.includes('.detail-description-input:focus + .detail-edit-foot .detail-character-count { opacity: 1;'),
  'el contador de descripción aparece únicamente con foco');

assert(remoteView.includes("label: 'Eliminar definitivamente'")
  && remoteView.includes('purgeAsset(item.name, item.id)')
  && remoteView.includes("item.kind === 'asset'"),
  'la papelera ofrece borrado definitivo para videos, junto a Restaurar');
assert(remoteView.includes('¿Eliminar "${name}" definitivamente?')
  && remoteView.includes('no se puede deshacer')
  && /purgeAsset[\s\S]{0,600}danger: true/.test(remoteView),
  'el borrado definitivo pide confirmación destructiva nombrando el video');
assert(remoteView.includes('window.api.freeframe.purgeAsset(assetId)')
  && remoteView.includes("invalidateContent('trash:global')"),
  'el borrado definitivo usa el canal dedicado y refresca la papelera');
assert(freeframeIpc.includes("ipcMain.handle('ff:purgeAsset'"),
  'el proceso principal expone el borrado definitivo');

// --- Tope de FFmpeg simultáneos según el perfil y techo real de recursos ---
assert(conversionGate.includes('const MAX_PARALLEL = 3;')
  && conversionGate.includes('while (active >= maxActive())')
  && conversionGate.includes('resourceProfile.concurrencyLimit()')
  && convertService.includes("require('./conversion-gate')")
  && convertService.includes('releaseGate = await conversionGate.acquire(')
  && convertService.includes('releaseGate?.()'),
  'toda conversión pide turno al portero único y lo devuelve siempre al terminar');
assert(conversionGate.includes('MEMORY_RESERVE_MAX_BYTES')
  && conversionGate.includes('MEMORY_RESERVE_SHARE = 0.30')
  && conversionGate.includes('process.getSystemMemoryInfo()'),
  'la conversión espera a que el sistema conserve su reserva de memoria libre');
assert(contracts.includes("'waiting'")
  && convertService.includes("jobs.update(inputFile, { phase: 'waiting' })")
  && preload.includes('onWaiting:')
  && convertView.includes('window.api.convert.onWaiting(applyWaiting)'),
  'esperar turno se informa en la interfaz y no parece un cuelgue');

// --- Minimizar no detiene ni congela el trabajo ---
assert(mainProcess.includes('backgroundThrottling: false'),
  'la ventana minimizada conserva sus temporizadores y la barra de progreso sigue viva');
assert(powerGuard.includes("powerSaveBlocker.start('prevent-app-suspension')")
  && convertService.includes('powerGuard.retain(powerKey)')
  && convertService.includes('powerGuard.release(powerKey)')
  && freeframeService.includes('powerGuard.retain(`upload:${videoId}`)')
  && freeframeService.includes('powerGuard.release(`upload:${videoId}`)')
  && mainProcess.includes('powerGuard.releaseAll()'),
  'mientras hay conversión o subida el sistema no se suspende, y al acabar se suelta');
// En los portátiles modernos "necesito ejecutarme" ya no implica "no te
// duermas": sin esta petición el equipo se suspendía a mitad de la conversión.
assert(powerGuard.includes('holdSystemAwake()')
  && powerGuard.includes('releaseSystemAwake(awakeHandle)')
  && windowsQos.includes('ES_SYSTEM_REQUIRED')
  && windowsQos.includes('SetThreadExecutionState'),
  'mientras queda trabajo se pide además que el equipo no entre en reposo');
// Windows reparte velocidad según lo que el usuario ve: minimizada, la
// aplicación y sus hijos (FFmpeg) caen a los núcleos de eficiencia.
assert(windowsQos.includes('SetProcessInformation')
  && windowsQos.includes('PROCESS_POWER_THROTTLING')
  && windowsQos.includes('state.StateMask = 0')
  && mainProcess.includes('requestHighQosForSelf()')
  && ffmpegRunner.includes('requestHighQos(child.pid)'),
  'la aplicación y cada FFmpeg quedan fuera del modo de eficiencia de Windows');
assert(!ffmpegRunner.includes('lowerWindowsPriority')
  && !ffmpegRunner.includes('PriorityClass='),
  'en Windows ya no se baja la prioridad: eso mandaba FFmpeg a los núcleos lentos');
assert(activityWatch.includes("powerMonitor.on('suspend'")
  && activityWatch.includes("window.on('minimize'")
  && activityWatch.includes("powerMonitor.on('on-battery'")
  && activityWatch.includes('if (!working()) return;')
  && mainProcess.includes("require('./app/activity-watch').register(getWindow)"),
  'minimizar, suspender o pasar a batería quedan en el historial, solo si hay trabajo');
assert(convertService.includes('createSpeedTracker()')
  && convertService.includes('speed.track(update.speed)')
  && convertService.includes('speedContext(speed.summary())'),
  'cada conversión deja su velocidad real en el historial y avisa si se desploma');
assert(convertBatch.includes('BrowserWindow.getAllWindows()')
  && convertBatch.includes("'video:batch'")
  && convertBatch.includes('await convertFile(entry.file)'),
  'el lote avanza en el proceso principal y avisa a cualquier ventana, incluso recargada');
assert(convertView.includes('window.api.convert.runBatch(')
  && convertView.includes('window.api.convert.onBatch(applyBatch)')
  && convertView.includes('window.api.convert.batchState()')
  && !convertView.includes('await window.api.convert.run('),
  'la interfaz pide el lote y se pinta por eventos: ya no recorre los archivos ella misma');
assert(convertIpc.includes("ipcMain.handle('video:convertBatch'")
  && convertIpc.includes("ipcMain.handle('video:batchState'")
  && convertIpc.includes('batch.cancelFile(inputFile)')
  && convertIpc.includes('batch.cancelAll()'),
  'cancelar alcanza tanto al archivo en curso como a los que esperan en el lote');

// --- La cola durable reanuda sin perder los archivos ---
assert(publicationService.includes('function missingSourceMessage(')
  && publicationService.includes('Vuelve a agregarlo.')
  && publicationService.includes('throw new Error(missingSourceMessage(job.filePath))'),
  'un origen ausente explica qué archivo falta en vez de mostrar un error técnico');
assert(publicationService.includes('function resolveVideoId(')
  && publicationService.includes('findUsableConversion(job.filePath)')
  && convertService.includes('function findUsableConversion(')
  && convertService.includes('function hasUsableOutput(')
  && videosRepo.includes('function listCompletedBySource('),
  'si el origen ya no está pero su conversión sigue completa, la cola la reutiliza');
assert(libraryService.includes('function sourceCheck(')
  && libraryService.includes('El archivo ya no está en esa ubicación.')
  && libraryService.includes('No hay permiso para leer el archivo.')
  && libraryService.includes('fs.constants.R_OK'),
  'el preflight rechaza archivos ilegibles antes de que entren a la cola');

// --- El renderer nunca deja la ventana en blanco ---
assert(rendererHealth.includes('recoveryPath')
  && rendererHealth.includes('window.loadFile(recoveryPath)')
  && rendererHealth.indexOf('Se detuvo la recuperación automática')
    < rendererHealth.indexOf('window.loadFile(recoveryPath)')
  && mainProcess.includes("'recovery.html'")
  && fs.existsSync(path.join(root, 'dist/renderer/recovery.html')),
  'agotar los reintentos muestra una pantalla de recuperación en vez de una ventana vacía');
assert(rendererHealth.includes('CRASHES_BEFORE_GPU_OFF = 2')
  && rendererHealth.includes('function hardwareAccelerationDisabled(')
  && rendererHealth.includes('function markStable(')
  && mainProcess.includes('app.disableHardwareAcceleration()')
  && mainProcess.indexOf('app.disableHardwareAcceleration()') < mainProcess.indexOf('app.whenReady().then('),
  'tras varios fallos nativos la aceleración por hardware queda desactivada al arrancar');
assert(uiGuard.includes("window.addEventListener('error'")
  && uiGuard.includes("window.addEventListener('unhandledrejection'")
  && uiGuard.includes('export function guarded')
  && app.includes('uiGuard.init()')
  && app.indexOf('uiGuard.init()') < app.indexOf('theme.init()'),
  'la red de seguridad del renderer se instala antes que cualquier vista');
assert(uiGuard.includes('Volver a cargar')
  && uiGuard.includes('window.location.reload()')
  && css.includes('.ui-recovery-card'),
  'un error sin capturar ofrece recargar con un aviso visible y con estilo');
assert(router.includes("guarded('router.onShow'")
  && router.includes("guarded('router.onHide'")
  && queueView.includes("guarded('publicationQueue.listener'"),
  'un oyente roto no corta el cambio de pestaña ni el aviso a las demás vistas');
assert(remoteView.includes('function fallbackToGrid(')
  && remoteView.includes("fallbackToGrid('El video que estabas viendo ya no está disponible.')")
  && remoteView.includes('if (!gridNode.childElementCount)'),
  'abandonar la carga del detalle devuelve a la rejilla con un mensaje y no en blanco');
assert(videoPlayer.includes('enableWorker: false')
  && !/content="[^"]*worker-src/.test(html),
  'el reproductor no usa worker y la CSP no abre esa puerta');

// --- Diagnóstico fiable de los fallos nativos ---
assert(activityLogService.includes('const NEVER_DEDUP')
  && activityLogService.includes('La interfaz se reinició después de un fallo.')
  && activityLogService.includes('se omitieron ')
  && rendererHealth.includes('La interfaz se reinició después de un fallo.'),
  'los fallos del renderer nunca se descartan por repetidos y se informa lo omitido');
assert(rendererHealth.includes('function rendererMemoryBytes(')
  && rendererHealth.includes('app.getAppMetrics()')
  && rendererHealth.includes('getOSProcessId()')
  && !rendererHealth.includes('jsHeapBytes')
  && !app.includes('jsHeapBytes'),
  'la memoria del renderer se mide en el proceso principal, no con el heap redondeado');
assert(rendererHealth.includes('gpuRuledOut')
  && rendererHealth.includes('Se volvió a activar la aceleración por hardware.'),
  'si apagar la aceleración no evita el fallo, se descarta la GPU y se reactiva');

console.log('ui-wiring: PASS');
