'use strict';

const path = require('path');
const fs = require('fs');

const { runFfmpeg } = require('../../core/ffmpeg/runner');
const { probe } = require('../../core/ffmpeg/probe');
const { createProgressParser, computeStats, createSpeedTracker } = require('./encoding/progress');
const { buildLadder } = require('./encoding/ladder');
const { buildHlsArgs, MASTER_NAME, PLAYLIST_NAME } = require('./encoding/hls');
const { detectBackend } = require('./encoding/hardware');
const { generateThumbnail } = require('../../core/ffmpeg/thumbnail');
const jobs = require('../../core/conversion-jobs');
const powerGuard = require('../../core/power-guard');
const conversionGate = require('./conversion-gate');
const {
  getRootOutputDir,
  getVideoOutputDir,
  ensureDir,
  removeDir,
  getDirSize
} = require('../../core/fs/storage');
const videosRepo = require('../../core/db/videos.repo');
const { sha256File } = require('../../core/fs/file-hash');
const { VIDEO_STATUS } = require('../../core/db/schema');
const activityLog = require('../../core/activity-log');
import type { ChildProcess } from 'node:child_process';
import type { WebContents } from 'electron';
import type { ConvertSuccess, EventChannelMap, VideoId } from '../../../shared/contracts/index';
import type { RawProgress, SpeedSummary } from './encoding/progress';
import type { LadderRung } from './encoding/ladder';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Espacio libre en el disco de salida, en bytes, o `null` si no se puede leer.
 *
 * Se incluye en el reporte de un fallo de conversion porque el disco lleno es
 * la causa mas frecuente y la mas invisible: FFmpeg aborta a mitad de un
 * segmento y su mensaje no siempre lo dice con claridad.
 */
function freeDiskBytes(dirPath: string): number | null {
  try {
    const stats = fs.statfsSync(dirPath);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

function formatGiB(bytes: number | null): string {
  if (bytes == null) return 'desconocido';
  return `${(bytes / (1024 ** 3)).toFixed(2)} GiB`;
}

/** "2.4x", o "desconocida" mientras FFmpeg no reporto ninguna velocidad. */
function formatSpeed(speed: number | null): string {
  if (speed == null || !Number.isFinite(speed) || speed <= 0) return 'desconocida';
  return `${speed.toFixed(2)}x`;
}

/**
 * Resumen de velocidad listo para el historial.
 *
 * Se guarda con cada conversion terminada: es lo unico que permite comparar
 * despues un "tarda mucho con la ventana minimizada" contra lo que de verdad
 * paso en ese equipo.
 */
function speedContext(summary: SpeedSummary): Record<string, string | number> {
  return {
    velocidadPromedio: formatSpeed(summary.average),
    velocidadMinima: formatSpeed(summary.min),
    velocidadMaxima: formatSpeed(summary.max),
    muestras: summary.samples
  };
}

/** Envia un evento al renderer solo si sigue vivo. */
function sendTo<K extends keyof EventChannelMap>(sender: WebContents | null, channel: K, payload: EventChannelMap[K]): void {
  if (!sender || sender.isDestroyed()) return;
  sender.send(channel, payload);
}

/**
 * La base es un registro secundario: si falla, la conversion tiene que
 * seguir igual. Cualquier error se loguea y se descarta.
 */
function safeDb<T>(operation: () => T, fallback: T | null = null): T | null {
  try {
    return operation();
  } catch (error) {
    const message = errorMessage(error);
    console.error('[db] operacion fallida:', message);
    activityLog.error('SQLite', 'No se pudo actualizar la biblioteca.', message);
    return fallback;
  }
}

/**
 * Detecta el codificador sin poder tumbar la conversion.
 * Si la deteccion falla se devuelve null y buildHlsArgs cae a CPU.
 */
async function safeBackend(): Promise<Awaited<ReturnType<typeof detectBackend>> | null> {
  try {
    return await detectBackend();
  } catch (error) {
    const message = errorMessage(error);
    console.error('[hardware] deteccion fallida:', message);
    activityLog.warning('Hardware', 'Falló la detección automática; se usará CPU.', message);
    return null;
  }
}

/** Tamano del archivo de origen, o null si no se puede leer. */
function fileSize(filePath: string): number | null {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return null;
  }
}

type ConversionResult = ConvertSuccess | { success: false; error: string; cancelled?: boolean };
type ContentJob = { sourcePath: string; promise: Promise<ConversionResult> };
const contentJobs = new Map<string, ContentJob>();

function sendJobSnapshot(): void {
  const windows = require('electron').BrowserWindow.getAllWindows();
  const items = jobs.snapshot();
  for (const window of windows) {
    if (!window.isDestroyed()) window.webContents.send('video:jobsChanged', items);
  }
}

function reusableConversion(contentHash: string): ConvertSuccess | null {
  const candidates = videosRepo.findReusableByContentHash(contentHash);
  const video = candidates.find((candidate: { outputDir: string | null; masterPlaylist: string | null; renditions?: Array<{ name: string }> }) =>
    candidate.outputDir && candidate.masterPlaylist && isUsableFile(candidate.masterPlaylist)
      && candidate.renditions?.length
      && !candidate.renditions.some((r) => !isUsableFile(path.join(candidate.outputDir!, r.name, PLAYLIST_NAME))));
  if (!video?.outputDir || !video.masterPlaylist) return null;
  return {
    success: true,
    outputDir: video.outputDir,
    masterPlaylist: video.masterPlaylist,
    renditions: video.renditions.map((r: { name: string; width: number; height: number; videoKbps: number; sizeBytes: number }) => ({
      ...r,
      audioKbps: 0,
      playlistPath: path.join(video.outputDir, r.name, PLAYLIST_NAME)
    })),
    usedCopy: video.usedCopy,
    backendId: 'cache',
    backendLabel: 'Conversión local reutilizada',
    thumbnailPath: null,
    sizeBytes: video.sizeBytes,
    videoId: video.id,
    reused: true
  };
}

function indexLegacyConversion(inputFile: string, contentHash: string): ConvertSuccess | null {
  const size = fileSize(inputFile);
  const candidates = videosRepo.listUnhashedCompletedBySource(inputFile, size);
  for (const candidate of candidates) {
    if (!candidate.outputDir || !candidate.masterPlaylist || !isUsableFile(candidate.masterPlaylist)) continue;
    if (!candidate.renditions?.length || candidate.renditions.some((rendition: { name: string }) =>
      !isUsableFile(path.join(candidate.outputDir!, rendition.name, PLAYLIST_NAME)))) continue;
    videosRepo.setContentHash(candidate.id, contentHash, size);
    return reusableConversion(contentHash);
  }
  return null;
}

function isUsableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

/** True si el archivo de origen sigue en disco y se puede leer. */
function isReadableSource(filePath: string): boolean {
  if (!isUsableFile(filePath)) return false;
  try {
    fs.accessSync(filePath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/** True si la carpeta HLS de un video esta completa y utilizable. */
function hasUsableOutput(video: {
  outputDir: string | null;
  masterPlaylist: string | null;
  renditions?: Array<{ name: string }>;
}): boolean {
  if (!video.outputDir || !video.masterPlaylist) return false;
  if (!isUsableFile(video.masterPlaylist)) return false;
  if (!video.renditions?.length) return false;
  return !video.renditions.some((rendition) =>
    !isUsableFile(path.join(video.outputDir!, rendition.name, PLAYLIST_NAME)));
}

/**
 * Conversion ya terminada de ese origen cuya salida sigue completa en disco.
 *
 * La cola de publicaciones la consulta al reanudar: si el archivo de origen
 * desaparecio pero la salida esta entera, se puede subir sin reconvertir.
 */
function findUsableConversion(sourcePath: string): { videoId: VideoId } | null {
  const candidates = videosRepo.listCompletedBySource(sourcePath);
  const video = candidates.find(hasUsableOutput);
  return video ? { videoId: video.id } : null;
}

/**
 * Mientras esta conversion viva, el sistema no puede suspenderse.
 *
 * Envuelve al trabajo real en vez de vivir dentro porque el calculo del hash
 * de un archivo grande ya tarda minutos, y con la ventana minimizada nada de
 * eso cuenta como actividad del usuario: Windows dormia el equipo a mitad del
 * trabajo y al despertar parecia que la cola se habia pausado sola.
 */
async function convertFile(inputFile: string, sender: WebContents | null = null): Promise<ConversionResult> {
  const powerKey = `convert:${inputFile}`;
  powerGuard.retain(powerKey);
  try {
    return await runConversion(inputFile, sender);
  } finally {
    powerGuard.release(powerKey);
  }
}

async function runConversion(inputFile: string, sender: WebContents | null = null): Promise<ConversionResult> {
    if (!jobs.reserve(inputFile)) {
      return { success: false as const, error: 'Ese archivo ya se está convirtiendo.' };
    }
    let contentHash: string;
    try {
      contentHash = await sha256File(inputFile);
    } catch (error) {
      jobs.unregister(inputFile);
      return { success: false, error: errorMessage(error) };
    }
    jobs.update(inputFile, { phase: 'checking-cache' });
    if (jobs.wasCancelled(inputFile)) {
      jobs.unregister(inputFile);
      return { success: false as const, cancelled: true, error: 'Conversión cancelada.' };
    }
    const reusable = reusableConversion(contentHash) || indexLegacyConversion(inputFile, contentHash);
    if (reusable) {
      jobs.unregister(inputFile);
      return reusable;
    }
    const pending = contentJobs.get(contentHash);
    if (pending) {
      jobs.unregister(inputFile);
      const result = await pending.promise;
      return result.success ? { ...result, reused: true } : result;
    }

    const operation: Promise<ConversionResult> = (async () => {
    let videoOutputDir: string | null = null;
    let videoId: VideoId | null = null;
    let releaseGate: (() => void) | null = null;

    try {
      // Un solo FFmpeg a la vez en todo el proceso. La pestaña Convertir y la
      // cola de publicaciones son dos bucles independientes; sin este portero
      // podian coincidir y duplicar el consumo real de CPU y disco.
      jobs.update(inputFile, { phase: 'waiting' });
      releaseGate = await conversionGate.acquire({
        label: path.basename(inputFile),
        isCancelled: () => jobs.wasCancelled(inputFile),
        onWait: (info: { reason: string }) => {
          sendTo(sender, 'video:waiting', { file: inputFile, reason: info.reason });
        }
      });
      if (jobs.wasCancelled(inputFile)) {
        return { success: false as const, cancelled: true, error: 'Conversión cancelada.' };
      }

      // La duracion permite convertir el avance en porcentaje; la
      // resolucion define la escalera de calidades. Sin un probe valido
      // no se puede decidir que renditions generar.
      jobs.update(inputFile, { phase: 'probing' });
      const info = await probe(inputFile);

      if (!info.ok) {
        return {
          success: false as const,
          error: info.error || 'No se pudo leer el video.'
        };
      }
      if (jobs.wasCancelled(inputFile)) {
        return { success: false as const, cancelled: true, error: 'Conversión cancelada.' };
      }

      const durationSec = info.durationSec || 0;
      const ladder = buildLadder(info);

      // La deteccion corre una sola vez por sesion y queda cacheada. Si
      // fallara por completo se sigue con CPU, que es el default de
      // buildHlsArgs: nunca debe impedir una conversion.
      const backend = await safeBackend();
      sendTo(sender, 'video:probe', {
        file: inputFile,
        info,
        ladder: ladder.map((r: LadderRung) => ({ name: r.name, width: r.width, height: r.height })),
        backend: backend ? { id: backend.id, label: backend.label, accelerated: backend.accelerated } : null
      });

      ensureDir(getRootOutputDir());
      videoOutputDir = getVideoOutputDir(inputFile, contentHash);
      // Si existe una carpeta sin una conversión reutilizable, es un intento
      // incompleto o corrupto. Se limpia completa para no mezclar segmentos
      // antiguos con el nuevo HLS.
      if (fs.existsSync(videoOutputDir)) removeDir(videoOutputDir);
      ensureDir(videoOutputDir);

      const {
        args, rungs, useCopy, backendId, backendLabel, resourceProfile, cpuBudget,
        accelerated, hardwareScaling
      } = buildHlsArgs({
        inputFile,
        outputDir: videoOutputDir,
        info,
        ladder,
        backend
      });

      // El muxer no siempre crea las subcarpetas de cada variante y
      // falla al escribir el primer segmento. Crearlas de antemano
      // cuesta nada y elimina el caso de borde.
      for (const rung of rungs) {
        ensureDir(path.join(videoOutputDir, rung.name));
      }

      videoId = safeDb(() => videosRepo.createVideoWithUniqueSlug({
        slug: path.basename(videoOutputDir),
        title: path.parse(inputFile).name,
        sourcePath: inputFile,
        sourceSize: fileSize(inputFile),
        durationSec: info.durationSec,
        width: info.width,
        height: info.height,
        fps: info.fps,
        videoCodec: info.videoCodec,
        audioCodec: info.audioCodec,
        gopSeconds: info.gopSeconds,
        outputDir: videoOutputDir,
        status: VIDEO_STATUS.CONVERTING,
        contentHash
      }));
      jobs.update(inputFile, { videoId, phase: 'converting', percent: 0, etaSec: null });
      if (!videoId) {
        activityLog.warning('SQLite', 'La conversión continuará, pero aún no tiene registro en Biblioteca.',
          path.basename(inputFile));
      }

      const speed = createSpeedTracker();
      const onProgressBlock = createProgressParser((update: RawProgress) => {
        const stats = computeStats(update, durationSec);
        // Una caida sostenida se anota en el momento, no al final: asi queda
        // junto a lo que el equipo hizo (minimizar, pasar a bateria) y se puede
        // leer la secuencia completa.
        if (speed.track(update.speed)) {
          activityLog.warning('Conversión',
            `La velocidad de ${path.basename(inputFile)} cayó a menos de la mitad.`,
            'Suele ocurrir cuando el sistema relega la aplicación: revisa si la ventana está minimizada o el equipo está con batería.',
            speedContext(speed.summary()));
        }
        jobs.update(inputFile, { phase: 'converting', percent: stats.percent, etaSec: stats.etaSec });
        sendTo(sender, 'video:progress', {
          file: inputFile,
          percent: stats.percent,
          etaSec: stats.etaSec,
          speed: update.speed,
          done: update.done
        });
      });

      activityLog.write('info', 'Conversión', `Iniciando ${path.basename(inputFile)}.`, backendLabel, {
        profile: resourceProfile,
        backend: backendId,
        cpuBudget,
        accelerated,
        hardwareScaling,
        renditions: rungs.length
      });
      const result = await runFfmpeg(args, {
        onSpawn: (child: ChildProcess) => jobs.register(inputFile, child),
        onStdout: onProgressBlock,
        // Bajar la prioridad del proceso que alimenta la tarjeta la deja
        // esperando frames: con codificador de hardware no se aplica aunque
        // el perfil sea Equilibrado, porque el CPU ya esta acotado por el
        // presupuesto de hilos.
        lowPriority: resourceProfile === 'balanced' && !accelerated
      });

      // Se consulta ANTES de desregistrar: al matar el proceso FFmpeg
      // devuelve codigo de error y sin esta marca seria indistinguible
      // de una falla real.
      const cancelled = jobs.wasCancelled(inputFile);
      if (cancelled) {
        // La carpeta quedo con segmentos incompletos que no sirven.
        removeDir(videoOutputDir);
        if (videoId) {
          safeDb(() => videosRepo.failVideo(videoId, {
            status: VIDEO_STATUS.CANCELLED,
            error: 'Conversion cancelada.'
          }));
        }
        return { success: false as const, cancelled: true, error: 'Conversion cancelada.' };
      }

      if (result.success) {
        if (!videoOutputDir) throw new Error('No se pudo determinar la carpeta de salida.');
        // FreeFrame genera esta misma portada al final de su worker. Hacerlo
        // localmente permite publicar el HLS sin recodificar en el servidor.
        jobs.update(inputFile, { phase: 'finishing', percent: 100, etaSec: 0 });
        const thumbnail = await generateThumbnail(inputFile, videoOutputDir);
        if (!thumbnail.success) {
          // La portada es opcional en FreeFrame: nunca invalida un HLS correcto.
          activityLog.warning('Portada', 'El video quedó listo, pero no se pudo generar su portada.',
            path.basename(inputFile));
        }

        sendTo(sender, 'video:progress', {
          file: inputFile,
          percent: 100,
          etaSec: 0,
          speed: 0,
          done: true
        });

        const payload: ConvertSuccess = {
          success: true,
          outputDir: videoOutputDir,
          masterPlaylist: path.join(videoOutputDir, MASTER_NAME),
          renditions: rungs.map((r: LadderRung) => ({
            name: r.name,
            width: r.width,
            height: r.height,
            videoKbps: r.videoKbps,
            audioKbps: r.audioKbps,
            playlistPath: path.join(videoOutputDir, r.name, PLAYLIST_NAME),
            sizeBytes: getDirSize(path.join(videoOutputDir, r.name))
          })),
          usedCopy: useCopy,
          backendId,
          backendLabel,
          thumbnailPath: thumbnail.success ? thumbnail.path : null,
          sizeBytes: getDirSize(videoOutputDir),
          resourceProfile,
          cpuBudget,
          accelerated
        };

        if (videoId) {
          safeDb(() => videosRepo.completeVideo(videoId, payload));
          payload.videoId = videoId;
        }

        activityLog.success('Conversión', `Terminó ${path.basename(inputFile)}.`, backendLabel,
          speedContext(speed.summary()));

        return payload;
      }

      // El espacio libre se mide ANTES de borrar la carpeta: si el disco se
      // lleno, borrarla primero mostraria un disco holgado y escondiria la
      // causa real del fallo.
      const freeBefore = freeDiskBytes(getRootOutputDir());
      removeDir(videoOutputDir);
      const errorMessage = result.error || result.stderr;
      activityLog.error('Conversión', `Falló ${path.basename(inputFile)}.`, errorMessage, {
        codigoDeSalida: result.code == null ? 'sin código' : result.code,
        espacioLibreEnDisco: formatGiB(freeBefore),
        calidades: rungs.length,
        motor: backendLabel,
        ...speedContext(speed.summary())
      });
      if (videoId) {
        safeDb(() => videosRepo.failVideo(videoId, {
          status: VIDEO_STATUS.ERROR,
          error: errorMessage
        }));
      }
      return { success: false as const, error: errorMessage };
    } catch (err) {
      const message = errorMessage(err);
      activityLog.error('Conversión', `Error inesperado en ${path.basename(inputFile)}.`, message);
      jobs.unregister(inputFile);
      if (videoOutputDir) removeDir(videoOutputDir);
      if (videoId) {
        safeDb(() => videosRepo.failVideo(videoId, {
          status: VIDEO_STATUS.ERROR,
          error: message
        }));
      }
      return { success: false as const, error: message };
    } finally {
      // Liberar el turno antes de desregistrar: si otra conversión espera, debe
      // poder arrancar en cuanto esta termina, falle o se cancele.
      releaseGate?.();
      jobs.unregister(inputFile);
    }
    })();
    const contentJob = { sourcePath: inputFile, promise: operation };
    contentJobs.set(contentHash, contentJob);
    try {
      return await operation;
    } finally {
      if (contentJobs.get(contentHash) === contentJob) contentJobs.delete(contentHash);
    }
}

/**
 * Cuántas conversiones pueden correr a la vez con el perfil actual. Lo usan
 * las colas para arrancar cada video apenas hay lugar; el portero aplica el
 * mismo tope por si dos colas piden a la vez.
 */
function conversionLimit(): number {
  return conversionGate.maxActive();
}

module.exports = {
  conversionLimit,
  sendJobSnapshot,
  convertFile,
  isUsableFile,
  isReadableSource,
  hasUsableOutput,
  findUsableConversion
};
