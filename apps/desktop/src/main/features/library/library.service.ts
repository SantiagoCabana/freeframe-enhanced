'use strict';

const fs = require('fs');

const videosRepo = require('../../core/db/videos.repo');
const { removeDir } = require('../../core/fs/storage');
const { revealPath } = require('../../core/fs/reveal');
const { scanAndRecover } = require('./library-scanner');
const activityLog = require('../../core/activity-log');
const jobs = require('../../core/conversion-jobs');
const freeframeService = require('../freeframe/freeframe.service');
const { videoIdentity } = require('./video-identity');
const path = require('path');
import type { LibraryListOptions, VideoId } from '../../../shared/contracts/index.js';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface ReconcileResult extends Record<string, unknown> {
  linked?: number;
  ambiguous?: number;
  complete?: boolean;
  links?: Array<{ name: string }>;
}

const deletingVideos = new Set<VideoId>();

/**
 * Motivo por el que un archivo no se puede convertir, o null si esta bien.
 * Se revisa antes de encolar para no descubrirlo a medio camino.
 */
function sourceCheck(filePath: string): string | null {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return 'El archivo ya no está en esa ubicación.';
  }
  if (!stat.isFile()) return 'Esa ruta no es un archivo.';
  if (stat.size === 0) return 'El archivo está vacío.';
  try {
    fs.accessSync(filePath, fs.constants.R_OK);
  } catch {
    return 'No hay permiso para leer el archivo.';
  }
  return null;
}

async function waitForStopped(videoId: VideoId, sourcePath: string, timeoutMs: number | null = 15000): Promise<boolean> {
  const deadline = timeoutMs === null ? null : Date.now() + timeoutMs;
  while ((jobs.isActive(sourcePath) || freeframeService.active.has(videoId))
    && (deadline === null || Date.now() < deadline)) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return !jobs.isActive(sourcePath) && !freeframeService.active.has(videoId);
}

function finishDelete(videoId: VideoId, sourcePath: string, outputDir: string | null, deleteFiles: boolean): void {
  if (deletingVideos.has(videoId)) return;
  deletingVideos.add(videoId);
  void waitForStopped(videoId, sourcePath, null).then((stopped) => {
    if (!stopped || !videosRepo.getVideo(videoId)) return;
    if (deleteFiles && outputDir) removeDir(outputDir);
    videosRepo.deleteVideo(videoId);
  }).catch((error) => {
    activityLog.error('Biblioteca', 'No se pudo terminar de eliminar el video.', errorMessage(error));
  }).finally(() => deletingVideos.delete(videoId));
}

/** Envuelve un handler para que un error de base nunca tumbe el renderer. */
function guard<T>(operation: () => T, fallback: T) {
  try {
    return { ok: true, data: operation() };
  } catch (error) {
    const message = errorMessage(error);
    console.error('[library] ', message);
    activityLog.error('Biblioteca', 'La operación no pudo completarse.', message);
    return { ok: false, error: message, data: fallback };
  }
}

/** Igual que `guard` pero para handlers asincronos. */
async function guardAsync<T>(operation: () => Promise<T>, fallback: T) {
  try {
    return { ok: true, data: await operation() };
  } catch (error) {
    const message = errorMessage(error);
    console.error('[library] ', message);
    activityLog.error('Biblioteca', 'La operación no pudo completarse.', message);
    return { ok: false, error: message, data: fallback };
  }
}

/**
 * Reparacion del vinculo con FreeFrame de los videos que quedaron "sin subir"
 * aunque ya esten publicados.
 *
 * Solo se llama desde `library:refresh`, es decir cuando el usuario pulsa
 * "Actualizar historial". Nunca desde `library:list` ni `library:stats`, que
 * son los que se disparan al entrar a la pestaña: abrir Historial no debe
 * generar trafico de red que nadie pidio.
 *
 * Nunca lanza. Es una mejora oportunista sobre el escaneo local, y un servidor
 * caido no puede convertir un "Actualizar historial" exitoso en un error.
 */
async function reconcileIfPossible(): Promise<ReconcileResult> {
  if (!freeframeService.hasSession()) return { skipped: 'sin sesion' };

  try {
    const result = await freeframeService.reconcile();

    if (result.linked > 0) {
      activityLog.success('Biblioteca',
        `Se recuperó el enlace de ${result.linked} ${result.linked === 1 ? 'video ya publicado' : 'videos ya publicados'}.`,
         result.links.map((link: { name: string }) => link.name).join(' · '));
    }

    // La ambigüedad no es un fallo, pero conviene dejar rastro: explica por
    // que un video que el usuario "sabe" que esta publicado sigue sin enlace.
    if (result.ambiguous > 0) {
      activityLog.info('Biblioteca',
        `${result.ambiguous} ${result.ambiguous === 1 ? 'conversión quedó' : 'conversiones quedaron'} sin enlazar por ser ambiguas.`,
        'Se necesita una coincidencia única para enlazar sin riesgo.');
    }

    return result;
  } catch (error) {
    // Un fallo de red deja el historial exactamente como estaba.
    const message = errorMessage(error);
    console.error('[library] reconciliación:', message);
    return { skipped: message, complete: false, linked: 0 };
  }
}

function list(options?: LibraryListOptions) {
  return guard(() => videosRepo.listVideos(options ?? {}), []);
}

function get(videoId: VideoId) {
  return guard(() => videosRepo.getVideo(videoId), null);
}

function stats() {
  return guard(
    () => videosRepo.getStats(),
    { total: 0, totalSize: 0, done: 0, failed: 0 }
  );
}

function preflight(filePaths: string[] = []) {
  return guard(() => {
    const accepted: string[] = [];
    const rejected: Array<{ path: string; name: string; reason: string }> = [];
    const batch = new Set<string>();
    for (const filePath of filePaths) {
      const identity = videoIdentity(filePath);
      const name = path.basename(filePath);
      const readable = sourceCheck(filePath);
      if (!identity) {
        rejected.push({ path: filePath, name, reason: 'El archivo no tiene un nombre de video válido.' });
      } else if (readable) {
        // Se comprueba aqui y no al convertir: un archivo ausente o ilegible
        // debe rechazarse antes de entrar a la cola, no fallar al reanudarla.
        rejected.push({ path: filePath, name, reason: readable });
      } else if (batch.has(filePath)) {
        rejected.push({ path: filePath, name, reason: 'El mismo archivo fue agregado dos veces al lote.' });
      } else {
        batch.add(filePath);
        accepted.push(filePath);
      }
    }
    return { accepted, rejected };
  }, { accepted: [], rejected: [] });
}

/**
 * Borra el registro y, si se pide, la carpeta de salida.
 * `removeDir` solo acepta rutas dentro del directorio de salida, asi que
 * una ruta manipulada no puede borrar nada fuera de ahi.
 */
function remove({ videoId, deleteFiles, cancelActive }: { videoId?: VideoId; deleteFiles?: boolean; cancelActive?: boolean } = {}) {
  return guardAsync(async () => {
    if (videoId === undefined) return { deleted: false, reason: 'not_found' };
    const video = videosRepo.getVideo(videoId);
    if (!video) return { deleted: false, reason: 'not_found' };
    const converting = jobs.isActive(video.sourcePath);
    const uploading = freeframeService.active.has(videoId);
    if ((converting || uploading) && !cancelActive) {
      return { deleted: false, reason: 'active' };
    }
    if (converting) jobs.cancel(video.sourcePath);
    if (uploading) {
      const control = freeframeService.active.get(videoId);
      if (control) control.cancelled = true;
    }
    if (converting || uploading) {
      const stopped = await waitForStopped(videoId, video.sourcePath);
      if (!stopped) {
        finishDelete(videoId, video.sourcePath, video.outputDir, Boolean(deleteFiles));
        return { deleted: false, reason: 'cancelling' };
      }
    }

    if (deleteFiles && video.outputDir) {
      removeDir(video.outputDir);
    }

    return { deleted: videosRepo.deleteVideo(videoId), filesDeleted: Boolean(deleteFiles) };
  }, { deleted: false, filesDeleted: false });
}

function clearCancelled() {
  return guard(() => ({ deleted: videosRepo.deleteCancelledVideos() }), { deleted: 0 });
}

/** Abre la carpeta de salida en el explorador de archivos del sistema. */
function reveal(videoId: VideoId) {
  return guard(() => {
    const video = videosRepo.getVideo(videoId);
    if (!video || !video.outputDir) return { revealed: false, reason: 'not_found' };

    return revealPath(video.outputDir);
  }, { revealed: false });
}

/** Indica si la carpeta de salida sigue existiendo en disco. */
function exists(videoId: VideoId) {
  return guard(() => {
    const video = videosRepo.getVideo(videoId);
    if (!video || !video.outputDir) return { exists: false };
    return { exists: fs.existsSync(video.outputDir) };
  }, { exists: false });
}

/**
 * Accion explicita del boton "Actualizar historial".
 *
 * Dos etapas, en este orden y no al reves:
 *   1. Escaneo local: importa y repara lo que hay en disco. Es lo que el
 *      boton siempre hizo y no depende de la red.
 *   2. Reconciliacion remota: recupera el enlace con FreeFrame de lo que ya
 *      estaba publicado. Necesita que el paso 1 haya corrido antes, porque
 *      un video recien importado tambien merece que se le busque su asset.
 *
 * La etapa 2 es opcional y silenciosa: sin sesion no corre, y si la red
 * falla el resultado local se devuelve igual.
 */
function refresh() {
  return guardAsync(async () => {
    const result = scanAndRecover();
    if (result.imported > 0 || result.repaired > 0 || result.invalid > 0 || result.conflicts > 0) {
      const message = `${result.imported} recuperados · ${result.repaired} reparados`;
      activityLog.info('Biblioteca', 'La revisión encontró cambios.',
        `${message} · ${result.invalid} incompletos · ${result.conflicts} conflictos`);
    }

    const remote = await reconcileIfPossible();

    return {
      ...result,
      relinked: typeof remote.linked === 'number' ? remote.linked : 0,
      ambiguous: typeof remote.ambiguous === 'number' ? remote.ambiguous : 0,
      remoteChecked: Boolean(remote.complete)
    };
  }, {
    scanned: 0, imported: 0, repaired: 0, existing: 0, invalid: 0, conflicts: 0,
    relinked: 0, ambiguous: 0, remoteChecked: false
  });
}

module.exports = {
  list,
  get,
  stats,
  preflight,
  remove,
  clearCancelled,
  reveal,
  exists,
  refresh
};
