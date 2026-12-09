'use strict';

const { app, crashReporter, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const activityLog = require('../core/activity-log');
const jobs = require('../core/conversion-jobs');
const publicationJobsRepo = require('../core/db/publication-jobs.repo');
import type { BrowserWindow, Details, RenderProcessGoneDetails } from 'electron';

// Recargar es casi siempre la salida buena: la interfaz vuelve sola y el
// trabajo sigue. El tope existe solo para no entrar en un bucle de arranques,
// asi que se mide en una franja amplia y con margen holgado; la pantalla de
// recuperacion debe ser el ultimo recurso, no la primera respuesta.
const RELOAD_WINDOW_MS = 10 * 60_000;
const MAX_RELOADS_PER_WINDOW = 5;
// Dos fallos seguidos pueden venir del driver de video, asi que se prueba a
// arrancar sin aceleracion. Si aun asi vuelve a fallar, queda demostrado que la
// GPU no era la causa y no se insiste: ver `recordCrash`.
const CRASH_WINDOW_MS = 10 * 60_000;
const CRASHES_BEFORE_GPU_OFF = 2;
// Tras este tiempo sin fallos se considera que la sesion es sana y el contador
// vuelve a cero: un fallo aislado de hace semanas no debe penalizar hoy.
const STABLE_RUN_MS = 5 * 60_000;
const HEALTH_STATE_FILE = 'renderer-health.json';
const reloads: number[] = [];
const processStartedAt = Date.now();
let stableMarked = false;
let lastHeartbeat: {
  receivedAt: string;
  eventLoopLagMs: number;
  rendererBytes: number | null;
} | null = null;
let heartbeatRegistered = false;

interface HealthState {
  crashes: number[];
  gpuDisabled: boolean;
  /** La GPU ya se descarto como causa: apagarla no evito el siguiente fallo. */
  gpuRuledOut: boolean;
}

/**
 * El estado vive en un JSON propio, no en SQLite: se lee antes de `ready`
 * (ahi es donde Electron acepta desactivar la aceleracion) y debe seguir
 * funcionando aunque la base de datos este tomada o danada.
 */
function statePath(): string {
  return path.join(app.getPath('userData'), HEALTH_STATE_FILE);
}

function readState(): HealthState {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath(), 'utf8')) as {
      crashes?: unknown;
      gpuDisabled?: unknown;
      gpuRuledOut?: unknown;
    };
    const crashes = Array.isArray(parsed.crashes)
      ? parsed.crashes.filter((value: unknown): value is number =>
        typeof value === 'number' && Number.isFinite(value))
      : [];
    return {
      crashes,
      gpuDisabled: parsed.gpuDisabled === true,
      gpuRuledOut: parsed.gpuRuledOut === true
    };
  } catch {
    return { crashes: [], gpuDisabled: false, gpuRuledOut: false };
  }
}

function writeState(state: HealthState): void {
  try {
    fs.mkdirSync(path.dirname(statePath()), { recursive: true });
    fs.writeFileSync(statePath(), JSON.stringify(state), 'utf8');
  } catch {
    // Archivo auxiliar: si el disco falla, la app igual debe arrancar.
  }
}

/** True si un arranque anterior decidio que esta maquina va mejor sin GPU. */
function hardwareAccelerationDisabled(): boolean {
  return readState().gpuDisabled;
}

/**
 * Anota el fallo y decide si el proximo arranque va sin aceleracion.
 * Devuelve cuantos fallos hay en la franja, para dejarlo en el registro.
 *
 * La desactivacion no es para siempre. Si la interfaz vuelve a fallar estando
 * ya sin aceleracion, la GPU queda descartada como causa: insistir solo
 * empeoraria el dibujado sin arreglar nada, asi que se vuelve a activar y se
 * marca para no repetir la prueba.
 */
function recordCrash(): number {
  const now = Date.now();
  const previous = readState();
  const crashes = previous.crashes.filter((at: number) => now - at <= CRASH_WINDOW_MS);
  crashes.push(now);

  if (previous.gpuDisabled) {
    writeState({ crashes, gpuDisabled: false, gpuRuledOut: true });
    if (!previous.gpuRuledOut) {
      activityLog.warning('Diagnóstico',
        'Se volvió a activar la aceleración por hardware.',
        'La interfaz falló también con la aceleración desactivada, así que el '
        + 'problema no está en la tarjeta de video y no tiene sentido renunciar '
        + 'a ella.');
    }
    return crashes.length;
  }

  const gpuDisabled = !previous.gpuRuledOut && crashes.length >= CRASHES_BEFORE_GPU_OFF;
  writeState({ crashes, gpuDisabled, gpuRuledOut: previous.gpuRuledOut });
  if (gpuDisabled) {
    activityLog.warning('Diagnóstico',
      'Se desactivó la aceleración por hardware para el próximo arranque.',
      `La interfaz falló ${crashes.length} veces en pocos minutos. `
      + 'Si vuelve a fallar sin ella, se reactivará sola.');
  }
  return crashes.length;
}

/**
 * La sesion lleva un buen rato en pie: se olvida el historial de fallos y el
 * presupuesto de recargas. Las decisiones sobre la GPU no se tocan, porque son
 * justamente lo que puede estar sosteniendo esta estabilidad.
 */
function markStable(): void {
  if (stableMarked || Date.now() - processStartedAt < STABLE_RUN_MS) return;
  stableMarked = true;
  reloads.length = 0;
  const state = readState();
  if (!state.crashes.length) return;
  writeState({ crashes: [], gpuDisabled: state.gpuDisabled, gpuRuledOut: state.gpuRuledOut });
}

function trimCrashDumps(): void {
  try {
    const dumpsDir = path.join(app.getPath('crashDumps'), 'pending');
    if (!fs.existsSync(dumpsDir)) return;
    const dumps = fs.readdirSync(dumpsDir)
      .filter((name: string) => name.endsWith('.dmp'))
      .map((name: string) => ({ name, modified: fs.statSync(path.join(dumpsDir, name)).mtimeMs }))
      .sort((left: { modified: number }, right: { modified: number }) => right.modified - left.modified);
    for (const dump of dumps.slice(5)) fs.rmSync(path.join(dumpsDir, dump.name), { force: true });
  } catch {
    // La retención es auxiliar; nunca debe impedir el arranque.
  }
}

function startCrashReporter(): void {
  try {
    trimCrashDumps();
    crashReporter.start({
      productName: 'FreeFrame-desktop',
      companyName: 'FreeFrame',
      submitURL: '',
      uploadToServer: false,
      compress: false,
      ignoreSystemCrashHandler: false,
      rateLimit: false
    });
  } catch (error) {
    activityLog.warning('Diagnóstico', 'No se pudo iniciar el registro local de fallos.',
      error instanceof Error ? error.message : String(error));
  }
}

function queueContext(): Record<string, unknown> {
  let publications: Array<{ phase?: string }> = [];
  try { publications = publicationJobsRepo.list(); } catch { publications = []; }
  const counts: Record<string, number> = {};
  for (const job of publications) {
    const phase = String(job.phase || 'unknown');
    counts[phase] = (counts[phase] || 0) + 1;
  }
  return {
    conversions: jobs.snapshot().map((job: { phase: string; percent: number | null }) => ({
      phase: job.phase,
      percent: job.percent
    })),
    publications: counts,
    memory: process.getSystemMemoryInfo(),
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
    appVersion: app.getVersion(),
    logicalCpus: (os.cpus() || []).length,
    rendererHeartbeat: lastHeartbeat
  };
}

function canReload(): boolean {
  const now = Date.now();
  while (reloads.length && now - reloads[0]! > RELOAD_WINDOW_MS) reloads.shift();
  if (reloads.length >= MAX_RELOADS_PER_WINDOW) return false;
  reloads.push(now);
  return true;
}

function attach(
  window: BrowserWindow,
  indexPath: string,
  isShuttingDown: () => boolean = () => false,
  recoveryPath: string | null = null
): void {
  window.webContents.on('unresponsive', () => {
    if (!isShuttingDown()) activityLog.warning('Interfaz', 'La interfaz dejó de responder temporalmente.', null, queueContext());
  });
  window.webContents.on('responsive', () => {
    if (!isShuttingDown()) activityLog.write('info', 'Interfaz', 'La interfaz volvió a responder.');
  });
  window.webContents.on('render-process-gone', (_event: unknown, details: RenderProcessGoneDetails) => {
    const reason = details.reason || 'unknown';
    if (isShuttingDown() || reason === 'clean-exit') return;
    const crashes = recordCrash();
    activityLog.error('Interfaz', 'La interfaz se reinició después de un fallo.',
      `${reason} · código ${details.exitCode}`, { ...queueContext(), recentCrashes: crashes });
    if (window.isDestroyed()) return;
    if (!canReload()) {
      activityLog.critical('Interfaz', 'Se detuvo la recuperación automática para evitar un ciclo de reinicios.',
        'Cierra y vuelve a abrir FreeFrame-desktop. La cola durable permanece guardada.');
      // El renderer esta muerto: sin esto la ventana queda en blanco y el
      // usuario no tiene forma de saber que paso ni que su cola sigue viva.
      if (recoveryPath) {
        setTimeout(() => {
          if (!window.isDestroyed()) void window.loadFile(recoveryPath);
        }, 500);
      }
      return;
    }
    setTimeout(() => {
      if (!window.isDestroyed()) void window.loadFile(indexPath);
    }, 500);
  });
}

/**
 * Memoria real del proceso del renderer, en bytes.
 *
 * Se mide desde aqui y no en la pagina: `performance.memory` redondea a
 * bloques de 10 MB y en los registros daba siempre el mismo valor, inservible
 * para ver si el consumo crecia antes de un fallo. `getAppMetrics()` informa el
 * working set del proceso del sistema operativo.
 */
function rendererMemoryBytes(contents: BrowserWindow['webContents']): number | null {
  try {
    const pid = contents.getOSProcessId();
    const metric = app.getAppMetrics().find((item: { pid: number }) => item.pid === pid);
    const kilobytes = metric?.memory?.workingSetSize;
    if (typeof kilobytes !== 'number' || !Number.isFinite(kilobytes)) return null;
    return Math.max(0, Math.round(kilobytes * 1024));
  } catch {
    return null;
  }
}

function registerHeartbeat(): void {
  if (heartbeatRegistered) return;
  heartbeatRegistered = true;
  ipcMain.on('renderer:heartbeat', (event: { sender: BrowserWindow['webContents'] }, payload: unknown) => {
    if (!payload || typeof payload !== 'object') return;
    const sample = payload as { eventLoopLagMs?: unknown };
    const lag = typeof sample.eventLoopLagMs === 'number' && Number.isFinite(sample.eventLoopLagMs)
      ? Math.min(60_000, Math.max(0, Math.round(sample.eventLoopLagMs))) : 0;
    lastHeartbeat = {
      receivedAt: new Date().toISOString(),
      eventLoopLagMs: lag,
      rendererBytes: rendererMemoryBytes(event.sender)
    };
    // El latido es el reloj natural de la sesion: si sigue llegando pasado el
    // umbral, la interfaz lleva rato sana y el historial puede olvidarse.
    markStable();
  });
}

function logChildGone(details: Details): void {
  if (details.reason === 'clean-exit') return;
  activityLog.error('Proceso auxiliar', `Terminó el proceso ${details.type}.`,
    `${details.reason} · código ${details.exitCode}`, {
      type: details.type,
      reason: details.reason,
      exitCode: details.exitCode,
      serviceName: details.serviceName || null,
      name: details.name || null
    });
}

module.exports = {
  CRASHES_BEFORE_GPU_OFF,
  HEALTH_STATE_FILE,
  startCrashReporter,
  registerHeartbeat,
  attach,
  logChildGone,
  canReload,
  queueContext,
  trimCrashDumps,
  hardwareAccelerationDisabled,
  recordCrash,
  markStable,
  readState,
  writeState
};
