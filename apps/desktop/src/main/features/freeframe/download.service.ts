import { dialog } from 'electron';
import { mkdtemp, writeFile, rm, statfs, stat, link } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import type { DownloadSnapshot, DownloadQuality } from '../../../shared/contracts/downloads.js';
import { variants, mediaPlaylist, masterUrl, childUrl, describeUrl, DownloadUrlError } from './download-playlist';
import { fetchPlaylist, fetchSegment } from './download-network';
import { logInfo, logWarning, logError, logSuccess } from './download-log';
import { suggestedFileName } from './download-name';
const api = require('./api');
const session = require('./session');
const power = require('../../core/power-guard');
const runner = require('../../core/ffmpeg/runner');
const preferencesRepo = require('../../core/db/preferences.repo');
const { createSlots } = require('../../core/slots');

const LAST_DIRECTORY = 'ui.download.lastDirectory';

/** Un trabajo de la cola: lo que se muestra más el destino y la calidad elegidos. */
interface DownloadJob extends DownloadSnapshot {
  qualityId: string;
  destination: string;
}

const TERMINAL = new Set<DownloadSnapshot['phase']>(['done', 'cancelled', 'error']);
/** Las filas terminadas se quedan a la vista, pero no crecen sin límite. */
const HISTORY = 20;

/** Descargas que avanzan a la vez; el resto espera turno en la cola. */
const MAX_DOWNLOADS = 3;

/** Lo que hace falta para cortar una descarga en marcha. */
interface RunningDownload {
  controller: AbortController;
  child: ChildProcess | null;
  done: Promise<void>;
}

const queue: DownloadJob[] = [];
const running = new Map<string, RunningDownload>();
// Bajar segmentos es casi todo red y se reparte bien entre varias descargas;
// ensamblar y verificar el MP4 lee el disco entero de una vez, y dos a la vez
// solo se estorban. Esa parte pasa de una en una.
const assembly = createSlots(1);
let stopped = false;
let published = '';

async function source(assetId: string, signal: AbortSignal) {
  if (!assetId || typeof assetId !== 'string') throw new Error('Video inválido.');
  const current = session.get();
  if (!current) throw new Error('Inicia sesión para descargar.');
  const result = await api.getAssetStream(assetId) as { url: string };
  const url = masterUrl(result.url, current.baseUrl);
  const text = await fetchPlaylist(url, 'la lista principal del video', signal);
  const choices = variants(text);
  logInfo(`Lista principal leída con ${choices.length} calidad(es).`, null,
    { video: assetId, direccion: describeUrl(url), lineas: text.split('\n').length,
      tipo: choices.length === 1 && !choices[0]?.uri ? 'una sola calidad' : 'varias calidades',
      calidades: choices.map((item) => item.label).join(', ') || 'sin etiquetas',
      rutas: choices.map((item) => item.uri || '(la propia lista)').join(' | ') });
  return { url, text, choices };
}

export async function qualities(assetId: string): Promise<DownloadQuality[]> {
  try {
    const data = await source(assetId, AbortSignal.timeout(120_000));
    return data.choices.map(({ uri: _uri, ...quality }) => quality);
  } catch (error: unknown) {
    report('No se pudieron consultar las calidades del video.', error, { video: assetId, etapa: 'calidades' });
    throw error;
  }
}

/** Keeps the rejected address in the log even when the user only sees a short message. */
function report(message: string, error: unknown, context: Record<string, string | number | boolean | null>): void {
  const detail = error instanceof Error ? error.message : String(error ?? 'fallo sin descripción');
  logError(message, detail, error instanceof DownloadUrlError
    ? { ...context, direccionRechazada: error.target }
    : context);
}
export function snapshot(): DownloadSnapshot[] {
  return queue.map(({ qualityId: _quality, destination: _destination, ...job }) => ({ ...job }));
}

/** Avisa a la cola de la ventana. Solo cuando algo visible cambia, para no inundar el canal. */
function publish(): void {
  const jobs = snapshot();
  const digest = jobs.map((job) => `${job.id}:${job.phase}:${job.percent}:${job.error ?? ''}`).join('|');
  if (digest === published) return;
  published = digest;
  const { BrowserWindow } = require('electron') as typeof import('electron');
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('ff:downloadChanged', jobs);
  }
}

/**
 * Cancela una descarga por su identificador. Si aún esperaba turno basta con
 * marcarla; si estaba en marcha hay que cortar su red y su FFmpeg, sin tocar
 * las otras descargas que avanzan al mismo tiempo.
 */
export function cancel(downloadId: string): boolean {
  const job = queue.find((item) => item.id === downloadId);
  if (!job || TERMINAL.has(job.phase)) return false;
  logWarning('Descarga cancelada por el usuario.', null,
    { video: job.assetId, etapa: job.phase, avance: `${job.percent}%` });
  const live = running.get(job.id);
  if (!live) {
    job.phase = 'cancelled';
    prune();
    publish();
    return true;
  }
  live.controller.abort();
  runner.killProcess(live.child);
  return true;
}

export function cancelAll(): number {
  let count = 0;
  // De atrás hacia adelante: así las activas se cortan cuando ya nadie espera turno.
  for (const job of [...queue].reverse()) if (cancel(job.id)) count += 1;
  return count;
}

export async function shutdown(): Promise<void> {
  stopped = true;
  cancelAll();
  await Promise.allSettled([...running.values()].map((live) => live.done));
}

async function ffmpeg(jobId: string, args: string[], signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const live = running.get(jobId);
  const result = await runner.runFfmpeg(args, { lowPriority: true, onSpawn: (process: ChildProcess) => {
    if (live) live.child = process;
    if (signal.aborted) runner.killProcess(process);
  } }) as { success: boolean; stderr: string };
  if (live) live.child = null;
  signal.throwIfAborted();
  if (!result.success) throw new Error('No se pudo generar o verificar el MP4. El video puede estar incompleto o usar un formato incompatible.');
  return result.stderr;
}

/** El nombre propuesto sale del video y la carpeta de la última descarga, como hace el navegador. */
function proposedPath(name: string): string {
  const file = suggestedFileName(name);
  const remembered = preferencesRepo.get(LAST_DIRECTORY, null) as unknown;
  return typeof remembered === 'string' && path.isAbsolute(remembered) ? path.join(remembered, file) : file;
}

export async function start(assetId: string, qualityId: string, name: string): Promise<DownloadSnapshot | null> {
  if (stopped) throw new Error('La aplicación se está cerrando.');
  const label = typeof name === 'string' && name.trim() ? name.trim() : 'Video';
  // El destino se pregunta siempre, incluso con la cola ocupada: así el usuario
  // responde una vez por video y luego puede olvidarse de la ventana.
  const chosen = await dialog.showSaveDialog({ title: 'Guardar video MP4', defaultPath: proposedPath(name),
    filters: [{ name: 'Video MP4', extensions: ['mp4'] }] });
  if (chosen.canceled || !chosen.filePath || stopped) {
    logInfo('El usuario cerró el diálogo para guardar sin elegir destino.', null, { video: assetId });
    return null;
  }
  const destination = chosen.filePath.endsWith('.mp4') ? chosen.filePath : `${chosen.filePath}.mp4`;
  // Dos filas no pueden apuntar al mismo archivo: la segunda sobrescribiría a la primera.
  if (queue.some((job) => !TERMINAL.has(job.phase) && job.destination === destination)) {
    logWarning('Ya hay una descarga en la cola con ese mismo destino.', null, { video: assetId, carpeta: path.dirname(destination) });
    throw new Error('Ya hay una descarga en la cola que guardará en ese archivo. Elige otro nombre.');
  }
  // Never overwrite an existing file, including one created while the dialog was open.
  try {
    await stat(destination);
    logWarning('Se eligió un archivo que ya existe y no se reemplaza.', null, { video: assetId, carpeta: path.dirname(destination) });
    throw new Error('Elige un nombre nuevo para no reemplazar un archivo existente.');
  } catch (error: unknown) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
  try { preferencesRepo.set(LAST_DIRECTORY, path.dirname(destination)); }
  catch { /* Recordar la carpeta es una comodidad: nunca debe impedir la descarga. */ }
  const job: DownloadJob = { id: randomUUID(), assetId, label, phase: 'queued', percent: 0, error: null, qualityId, destination };
  queue.push(job);
  logInfo('Descarga añadida a la cola.', null, { video: assetId, titulo: label, enEspera: queue.filter((item) => item.phase === 'queued').length });
  publish();
  pump();
  return { id: job.id, assetId, label, phase: job.phase, percent: 0, error: null };
}

/** Arranca descargas en orden de llegada hasta llenar los turnos libres. */
function pump(): void {
  while (!stopped && running.size < MAX_DOWNLOADS) {
    const next = queue.find((job) => job.phase === 'queued');
    if (!next) return;
    next.phase = 'downloading';
    const controller = new AbortController();
    const live: RunningDownload = { controller, child: null, done: Promise.resolve() };
    running.set(next.id, live);
    publish();
    live.done = execute(next, next.qualityId, next.destination, controller.signal).finally(() => {
      running.delete(next.id);
      pump();
    });
  }
}

async function execute(job: DownloadSnapshot, qualityId: string, destination: string, signal: AbortSignal): Promise<void> {
  let directory: string | null = null;
  let stage = 'lista principal del video';
  let position: string | null = null;
  power.retain(`download:${job.id}`);
  try {
    const data = await source(job.assetId, signal);
    const variant = data.choices.find((item) => item.id === qualityId);
    if (!variant) throw new Error('La calidad ya no está disponible. Vuelve a abrir el selector.');
    const url = variant.uri ? childUrl(variant.uri, data.url) : data.url;
    stage = 'lista de la calidad elegida';
    const playlist = mediaPlaylist(variant.uri ? await fetchPlaylist(url, 'la lista de la calidad elegida', signal) : data.text);
    logInfo(`Descarga iniciada en ${variant.label}.`, null,
      { video: job.assetId, calidad: variant.label, direccion: describeUrl(url),
        segmentos: playlist.segments.length, duracionEsperada: `${playlist.duration.toFixed(2)} s` });
    stage = 'descarga de segmentos';
    directory = await mkdtemp(path.join(path.dirname(destination), '.freeframe-download-'));
    let total = 0;
    for (let i = 0; i < playlist.segments.length; i++) {
      signal.throwIfAborted();
      const segment = playlist.segments[i]!;
      const space = await statfs(directory);
      if (space.bavail * space.bsize < Math.max(total + 64 * 1024 * 1024, 128 * 1024 * 1024)) throw new Error('No hay suficiente espacio libre para descargar y ensamblar el video.');
      const local = `segment-${i}.ts`;
      position = `${i + 1} de ${playlist.segments.length}`;
      total += await fetchSegment(childUrl(segment.uri, url), `el segmento ${position}`, path.join(directory, local), signal);
      playlist.lines[segment.line] = local;
      job.percent = Math.floor((i + 1) / playlist.segments.length * 80);
      publish();
    }
    position = null;
    const playlistPath = path.join(directory, 'video.m3u8');
    await writeFile(playlistPath, playlist.lines.join('\n'));
    const output = path.join(directory, 'video.mp4');
    // Mientras otra descarga ensambla, esta espera con todo bajado.
    const seconds = await assembly.run(async () => {
      job.phase = 'assembling';
      publish();
      stage = 'ensamblado del MP4';
      await ffmpeg(job.id, ['-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'file,crypto', '-i', playlistPath, '-map', '0:v:0', '-map', '0:a?', '-c', 'copy', '-movflags', '+faststart', '-y', output], signal);
      job.phase = 'checking'; job.percent = 90;
      publish();
      stage = 'verificación del MP4';
      const report = await ffmpeg(job.id, ['-nostdin', '-v', 'info', '-xerror', '-i', output, '-t', '0', '-map', '0:v:0', '-map', '0:a?', '-f', 'null', '-'], signal);
      await ffmpeg(job.id, ['-nostdin', '-v', 'error', '-xerror', '-i', output, '-map', '0:v:0', '-map', '0:a?', '-f', 'null', '-'], signal);
      const duration = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(report);
      const measured = duration ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : 0;
      if (Math.abs(measured - playlist.duration) > Math.max(1, playlist.duration * 0.002)) {
        logError('El MP4 no duraba lo mismo que el video original.', null,
          { video: job.assetId, duracionMp4: `${measured.toFixed(2)} s`, duracionEsperada: `${playlist.duration.toFixed(2)} s` });
        throw new Error('La duración del MP4 no coincide con el video completo.');
      }
      return measured;
    }, signal);
    signal.throwIfAborted();
    stage = 'guardado del archivo';
    await link(output, destination);
    job.phase = 'done'; job.percent = 100;
    logSuccess('Video descargado correctamente.', null,
      { video: job.assetId, calidad: variant.label, tamano: `${(total / 1048576).toFixed(1)} MB`,
        duracion: `${seconds.toFixed(2)} s`, carpeta: path.dirname(destination) });
  } catch (error: unknown) {
    job.phase = signal.aborted ? 'cancelled' : 'error';
    job.error = signal.aborted ? null : error instanceof Error && !/https?:|token|bearer/i.test(error.message) ? error.message : 'No se pudo completar la descarga.';
    if (!signal.aborted) {
      report('Falló la descarga del video.', error,
        { video: job.assetId, etapa: stage, segmento: position ?? 'no aplica', calidadSolicitada: qualityId });
    }
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    power.release(`download:${job.id}`);
    prune();
    publish();
  }
}

/** Conserva el historial reciente sin dejar que la cola crezca para siempre. */
function prune(): void {
  const finished = queue.filter((job) => TERMINAL.has(job.phase));
  for (const job of finished.slice(0, Math.max(0, finished.length - HISTORY))) {
    queue.splice(queue.indexOf(job), 1);
  }
}
