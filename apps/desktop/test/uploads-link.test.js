'use strict';

/**
 * Pruebas de `uploadsRepo.linkExistingRemote` contra SQLite de verdad.
 *
 * Lo que importa aca no es que el UPDATE corra, sino la garantia que sostiene
 * toda la reconciliacion: un vinculo ya terminado NUNCA se pisa. Esa promesa
 * vive en el SQL, asi que probarla con un doble no probaria nada.
 *
 * Se usa una base temporal en disco. `electron` se intercepta porque el modulo
 * de base pide `app.getPath('userData')`.
 */

const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3u8-uploads-'));

const originalLoad = Module._load;
Module._load = function patched(request, parent, isMain) {
  if (request === 'electron') return { app: { getPath: () => tempDir } };
  return originalLoad.call(this, request, parent, isMain);
};

let db;
let uploadsRepo;
let videosRepo;
let publicationJobsRepo;
let uploadReportsRepo;
try {
  db = require('../dist/main/core/db/index').getDb();
  uploadsRepo = require('../dist/main/core/db/uploads.repo');
  videosRepo = require('../dist/main/core/db/videos.repo');
  publicationJobsRepo = require('../dist/main/core/db/publication-jobs.repo');
  uploadReportsRepo = require('../dist/main/core/db/upload-reports.repo');
} catch (error) {
  Module._load = originalLoad;
  fs.rmSync(tempDir, { recursive: true, force: true });
  // better-sqlite3 se compila contra Electron, no contra el Node del sistema.
  // Sin binario utilizable no hay nada que probar aca; no es un fallo del
  // codigo bajo prueba y no debe romper la tanda.
  console.log(`uploads-link: SKIP (${error.message.split('\n')[0]})`);
  process.exit(0);
}
Module._load = originalLoad;

let checks = 0;
function eq(actual, expected, message) {
  assert.deepStrictEqual(actual, expected, message);
  checks += 1;
}

function nuevoVideo(slug) {
  const id = videosRepo.createVideo({
    slug,
    title: slug,
    sourcePath: `/videos/${slug}.mp4`,
    outputDir: `/salida/${slug}`,
    status: 'done'
  });
  return id;
}

eq(db.pragma('user_version', { simple: true }), 8, 'la base aplica las migraciones de huellas, publicaciones, cola durable, version reanudable e informe de subidas');

// --- Cola durable: conserva lote, destino y recuperación --------------------
const queueInputs = ['uno', 'dos', 'tres', 'cuatro'].map((name, position) => ({
  id: `job-${position + 1}`,
  label: `${name}.mp4`,
  filePath: `/videos/${name}.mp4`,
  options: { projectId: 'proj-lote', folderId: 'folder-lote', title: name }
}));
publicationJobsRepo.insertMany(queueInputs);
eq(publicationJobsRepo.list().length, 4, 'persiste los cuatro videos del lote antes de procesar');
eq(publicationJobsRepo.nextQueued().id, 'job-1', 'respeta el orden original del lote');
publicationJobsRepo.update('job-1', { phase: 'converting', percent: 41 });
publicationJobsRepo.update('job-2', { phase: 'uploading', percent: 28 });
publicationJobsRepo.update('job-4', { phase: 'uploading', percent: 12 });
publicationJobsRepo.update('job-4', { phase: 'paused', pausedFrom: 'uploading' });
eq(publicationJobsRepo.recoverInterrupted(), 4, 'pausa trabajos activos y pendientes al reiniciar');
eq(publicationJobsRepo.list().map((job) => job.phase), ['paused', 'paused', 'paused', 'paused'],
  'ningún trabajo se reanuda automáticamente y el activo sigue siendo recuperable');
eq(publicationJobsRepo.get('job-2').options.folderId, 'folder-lote', 'conserva la carpeta de destino al recuperar');
eq(publicationJobsRepo.resumeAll(), 4, 'reanuda el trabajo interrumpido y todos los pendientes');
eq(publicationJobsRepo.list().map((job) => job.phase), ['queued', 'queued', 'queued', 'queued'],
  'reanudar recupera todo el lote pausado');
eq(publicationJobsRepo.nextQueued().id, 'job-1', 'reanudar comienza por el trabajo que estaba activo');

// --- Reanudar un video ya convertido no lo vuelve a convertir ---------------
// Este es el fallo que se vio en produccion: al cerrar la app durante la subida
// el trabajo perdia su video convertido, volvia a la cola como si nada se
// hubiera hecho y al reanudar fallaba porque el archivo de origen ya no estaba.
const subiendo = nuevoVideo('video-en-subida');
publicationJobsRepo.insertMany([{
  id: 'job-subiendo',
  label: 'en-subida.mp4',
  filePath: '/videos/en-subida.mp4',
  options: { projectId: 'proj-lote', folderId: null, title: 'en-subida' }
}]);
publicationJobsRepo.update('job-subiendo', { phase: 'uploading', videoId: subiendo, percent: 73 });
publicationJobsRepo.recoverInterrupted();
eq(publicationJobsRepo.get('job-subiendo').pausedFrom, 'uploading',
  'un trabajo que ya estaba subiendo recuerda que no necesita convertirse otra vez');
eq(publicationJobsRepo.get('job-subiendo').videoId, subiendo,
  'la conversión ya hecha sobrevive al cierre de la aplicación');
const reanudados = publicationJobsRepo.resumeAll();
assert(reanudados >= 1, 'reanudar también alcanza a los trabajos que estaban subiendo');
checks += 1;
eq(publicationJobsRepo.get('job-subiendo').phase, 'queued',
  'el trabajo vuelve a la cola para retomar la subida');
eq(publicationJobsRepo.get('job-subiendo').videoId, subiendo,
  'al reanudar conserva el video convertido y no vuelve a leer el archivo de origen');
// Un trabajo sin conversión previa sí debe volver a convertirse.
publicationJobsRepo.update('job-3', { phase: 'converting', percent: 5 });
publicationJobsRepo.recoverInterrupted();
eq(publicationJobsRepo.get('job-3').pausedFrom, 'queued',
  'sin video convertido el trabajo vuelve al principio, que es lo correcto');
publicationJobsRepo.resumeAll();

// --- Caso normal: repara un vínculo perdido ---------------------------------

const perdido = nuevoVideo('video-perdido');
eq(uploadsRepo.linkExistingRemote(perdido, {
  assetId: 'asset-1',
  projectId: 'proj-1',
  remoteUrl: 'https://freeframe.example/projects/proj-1/assets/asset-1'
}), 'linked', 'enlaza un video sin subir');

const reparado = uploadsRepo.getByVideo(perdido);
eq(reparado.status, 'done', 'queda como publicado');
eq(reparado.assetId, 'asset-1', 'guarda el asset');
eq(reparado.projectId, 'proj-1', 'guarda el proyecto');
eq(reparado.progress, 100, 'el progreso queda completo');
eq(reparado.error, null, 'limpia el error anterior');
eq(reparado.totalFiles, null,
  'no inventa contadores de transferencia: no se subió nada');
eq(reparado.totalBytes, null, 'ídem con los bytes');

// La tarjeta necesita justo estos tres campos para mostrar
// "Publicado" + "Ver en FreeFrame".
const listado = videosRepo.listVideos({ limit: 10 }).find((item) => item.id === perdido);
eq(listado.uploadStatus, 'done', 'el listado ya lo reporta como publicado');
eq(listado.uploadAssetId, 'asset-1', 'con su asset');
eq(listado.uploadProjectId, 'proj-1', 'y su proyecto, que arma el enlace');

// --- Idempotencia -----------------------------------------------------------

eq(uploadsRepo.linkExistingRemote(perdido, {
  assetId: 'asset-1', projectId: 'proj-1', remoteUrl: 'x'
}), 'preserved', 'repetir la operación no vuelve a enlazar');

// --- La garantía central: un `done` no se pisa ------------------------------

const publicado = nuevoVideo('video-publicado');
const publicacionReal = uploadsRepo.markQueued(publicado, 'proj-real', null);
uploadsRepo.markDone(publicacionReal, {
  assetId: 'asset-real',
  versionId: 'ver-real',
  remoteUrl: 'https://freeframe.example/projects/proj-real/assets/asset-real',
  totalFiles: 120,
  totalBytes: 5000
});

eq(uploadsRepo.linkExistingRemote(publicado, {
  assetId: 'asset-conjetura',
  projectId: 'proj-otro',
  remoteUrl: 'https://freeframe.example/projects/proj-otro/assets/asset-conjetura'
}), 'preserved', 'una conjetura no sobrescribe una subida real');

const intacto = uploadsRepo.getByVideo(publicado);
eq(intacto.assetId, 'asset-real', 'el asset real sobrevive');
eq(intacto.totalFiles, 120, 'y sus contadores también');

// --- Una subida con error sí se puede reparar -------------------------------

const fallido = nuevoVideo('video-fallido');
const publicacionFallida = uploadsRepo.markQueued(fallido, 'proj-1', null);
uploadsRepo.markError(publicacionFallida, 'Se cortó la conexión al registrar.');
eq(uploadsRepo.linkExistingRemote(fallido, {
  assetId: 'asset-2', projectId: 'proj-1', remoteUrl: 'https://freeframe.example/x'
}), 'linked', 'una subida en error sí se repara: el asset pudo haberse creado');
eq(uploadsRepo.getByVideo(fallido).error, null, 'y el mensaje de error se limpia');

// --- Cada publicación conserva su enlace -----------------------------------

const segundaPublicacion = uploadsRepo.markQueued(publicado, 'proj-otro', 'folder-2');
uploadsRepo.markDone(segundaPublicacion, {
  assetId: 'asset-segundo', versionId: 'ver-segunda',
  remoteUrl: 'https://freeframe.example/projects/proj-otro/assets/asset-segundo',
  totalFiles: 80, totalBytes: 4000
});
const publicaciones = uploadsRepo.listByVideo(publicado);
eq(publicaciones.length, 2, 'dos publicaciones del mismo HLS se conservan por separado');
eq(publicaciones.map((item) => item.assetId), ['asset-segundo', 'asset-real'],
  'cada publicación mantiene su propio asset y orden cronológico');
eq(videosRepo.getVideo(publicado).publications.length, 2,
  'la biblioteca expone el historial completo de publicaciones');

// --- Reutilización por contenido -------------------------------------------

const cache = videosRepo.createVideo({
  slug: 'cache-contenido',
  title: 'Cache de contenido',
  sourcePath: '/videos/original.mp4',
  outputDir: '/salida/cache-contenido--abc123',
  status: 'done',
  contentHash: 'abc123'
});
eq(videosRepo.findReusableByContentHash('abc123')[0].id, cache,
  'la biblioteca localiza una conversión terminada por su huella exacta');
eq(videosRepo.findReusableByContentHash('otra-huella'), [],
  'una huella distinta nunca reutiliza el HLS');

const canceladoUno = videosRepo.createVideo({
  slug: 'cancelado-uno', title: 'Cancelado uno', sourcePath: '/videos/cancelado-uno.mp4',
  outputDir: '/salida/cancelado-uno', status: 'cancelled'
});
videosRepo.createVideo({
  slug: 'cancelado-dos', title: 'Cancelado dos', sourcePath: '/videos/cancelado-dos.mp4',
  outputDir: '/salida/cancelado-dos', status: 'cancelled'
});
eq(videosRepo.deleteCancelledVideos(), 2,
  'limpiar cancelados elimina todos los registros cancelados en una operación');
eq(videosRepo.getVideo(canceladoUno), null, 'un registro cancelado limpiado deja de existir');
eq(videosRepo.getVideo(publicado)?.id, publicado,
  'limpiar cancelados nunca elimina conversiones publicadas');

// --- Entradas inválidas -----------------------------------------------------

eq(uploadsRepo.linkExistingRemote(perdido, { assetId: null }), 'preserved',
  'sin asset no hay nada que enlazar');
eq(uploadsRepo.linkExistingRemote(999999, { assetId: 'a' }), 'preserved',
  'un video inexistente no crea filas huérfanas');
eq(db.prepare('SELECT COUNT(*) AS total FROM publications').get().total, 4,
  'la tabla conserva solo publicaciones reales y reparadas');

// --- Informe de subidas: las cuatro marcas sobreviven al cierre -------------
//
// El renglon se llena a lo largo de minutos, asi que lo que importa es que
// siga ahi si la aplicacion se cierra a media subida.

const reportVideo = nuevoVideo('informe');
uploadReportsRepo.open('rep-1', { label: 'Informe.mp4', sourcePath: '/videos/informe.mp4', videoId: reportVideo });
eq(uploadReportsRepo.get('rep-1').attempts, 1, 'el renglon nace con un intento');

uploadReportsRepo.update('rep-1', {
  convertStartedAt: '2026-11-07T10:00:00.000Z',
  convertEndedAt: '2026-11-07T10:02:00.000Z',
  uploadStartedAt: '2026-11-07T10:02:10.000Z',
  accelerated: true,
  usedCopy: false,
  cpuBudget: 8
});
const parcial = uploadReportsRepo.get('rep-1');
eq(parcial.convertStartedAt, '2026-11-07T10:00:00.000Z', 'conserva la marca de inicio de conversion');
eq(parcial.uploadStartedAt, '2026-11-07T10:02:10.000Z', 'conserva la marca de inicio de subida');
eq([parcial.accelerated, parcial.usedCopy], [true, false],
  'los booleanos sobreviven al viaje por SQLite sin volverse numeros');
eq(parcial.outcome, null, 'un renglon a medias no tiene resultado todavia');
eq(uploadReportsRepo.listUnwritten().length, 0, 'lo que aun no termino no se publica');

eq(uploadReportsRepo.closeInterrupted(), 1, 'el cierre brusco cierra el renglon abierto');
eq(uploadReportsRepo.get('rep-1').outcome, 'interrupted', 'lo marca como interrumpido');
eq(uploadReportsRepo.listUnwritten().length, 1, 'queda pendiente de volcar al TXT');

uploadReportsRepo.open('rep-1', { label: 'Informe.mp4' });
const reintento = uploadReportsRepo.get('rep-1');
eq(reintento.attempts, 2, 'reabrir el mismo trabajo suma un intento en vez de duplicar el renglon');
eq([reintento.outcome, reintento.writtenAt], [null, null], 'el reintento limpia el resultado anterior');
eq(db.prepare('SELECT COUNT(*) AS total FROM upload_reports').get().total, 1,
  'un video con reintentos ocupa un solo renglon en la base');

uploadReportsRepo.update('rep-1', { uploadEndedAt: '2026-11-07T10:30:00.000Z', outcome: 'done' });
uploadReportsRepo.update('rep-1', { writtenAt: new Date().toISOString() });
eq(uploadReportsRepo.listUnwritten().length, 0, 'lo ya publicado no se vuelve a volcar');

require('../dist/main/core/db/index').closeDb();
fs.rmSync(tempDir, { recursive: true, force: true });
console.log(`uploads-link: PASS (${checks} comprobaciones)`);
