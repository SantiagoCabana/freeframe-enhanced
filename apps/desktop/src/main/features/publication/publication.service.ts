'use strict';

const { BrowserWindow } = require('electron');
const crypto = require('crypto');
const path = require('path');
const repo = require('../../core/db/publication-jobs.repo');
const conversionJobs = require('../../core/conversion-jobs');
const freeframeService = require('../freeframe/freeframe.service');
const { convertFile, isReadableSource, findUsableConversion, conversionLimit } = require('../convert/convert.service');
const uploadReport = require('./upload-report');
const jobHeartbeat = require('./job-heartbeat');
const { createUploadEta } = require('./upload-eta');
const { uploadVideo } = freeframeService;
import type {
  ConversionJobSnapshot,
  PublicationJobInput,
  PublicationJobSnapshot,
  PublicationPhase,
  UploadProgress
} from '../../../shared/contracts/index.js';

let stopped = false;
let lastBroadcast = 0;
let broadcastTimer: NodeJS.Timeout | null = null;
let unsubscribeConversions: (() => void) | null = null;
let processing: Promise<void> | null = null;
let shutdownPromise: Promise<void> | null = null;

/**
 * Trabajos cuya subida espera a que vuelva la red. Vive en memoria a
 * proposito: al reabrir la app la subida empieza otra vez a intentar, asi que
 * guardarlo solo mostraria un "reconectando" viejo.
 */
const reconnecting = new Set<string>();

function snapshots(): PublicationJobSnapshot[] {
  const jobs = repo.list() as PublicationJobSnapshot[];
  if (reconnecting.size === 0) return jobs;
  return jobs.map((job) => (reconnecting.has(job.id) && job.phase === 'uploading'
    ? { ...job, reconnecting: true }
    : job));
}

function setReconnecting(id: string, offline: boolean): void {
  if (offline === reconnecting.has(id)) return;
  if (offline) reconnecting.add(id);
  else reconnecting.delete(id);
  broadcast(true);
}

function broadcast(force = false): void {
  if (stopped) return;
  const now = Date.now();
  if (!force && now - lastBroadcast < 100) {
    if (!broadcastTimer) {
      broadcastTimer = setTimeout(() => {
        broadcastTimer = null;
        if (stopped) return;
        broadcast(true);
      }, 100 - (now - lastBroadcast));
    }
    return;
  }
  lastBroadcast = now;
  const payload = snapshots();
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send('publication:jobsChanged', payload);
    }
  }
}

function update(id: string, changes: Parameters<typeof repo.update>[1], force = false): void {
  if (stopped) return;
  repo.update(id, changes);
  broadcast(force);
  // Un cambio de fase es lo que de verdad interesa al otro lado ("ya esta
  // subiendo", "fallo"); el avance dentro de una fase espera al siguiente
  // latido para no hacer una peticion por cada bloque de progreso.
  if ((changes as { phase?: PublicationPhase })?.phase) jobHeartbeat.nudge();
}

function phaseFromConversion(phase: string): PublicationPhase {
  return phase === 'cancelled' ? 'cancelled' : 'converting';
}

function onConversions(active: ConversionJobSnapshot[]): void {
  if (stopped) return;
  for (const current of repo.list() as PublicationJobSnapshot[]) {
    if (current.phase !== 'converting' || !current.filePath) continue;
    const progress = active.find((job) => job.file === current.filePath);
    if (!progress) continue;
    update(current.id, {
      phase: phaseFromConversion(progress.phase),
      videoId: progress.videoId,
      percent: progress.percent,
      etaSec: progress.etaSec
    });
  }
}

/**
 * Aviso corto: la fila de la cola es estrecha y un parrafo ahi no se lee.
 * El nombre del archivo es lo unico que el usuario necesita para actuar.
 */
function missingSourceMessage(filePath: string): string {
  return `No se encuentra "${path.basename(filePath)}". Vuelve a agregarlo.`;
}

/**
 * Video listo para subir, si lo hay.
 *
 * Primero el que el propio trabajo ya tenía. Si no lo tiene y el archivo de
 * origen ya no está, se busca una conversión anterior de ese mismo origen
 * cuya carpeta HLS siga completa: así la reanudación sube lo ya convertido
 * en vez de fallar. Con el origen presente no se reutiliza nada aquí, porque
 * convertFile ya compara por hash y detecta si el archivo cambió.
 */
function resolveVideoId(job: PublicationJobSnapshot): number | null {
  if (job.videoId) return job.videoId;
  if (!job.filePath || isReadableSource(job.filePath)) return null;
  const reusable = findUsableConversion(job.filePath) as { videoId: number } | null;
  return reusable ? reusable.videoId : null;
}

/**
 * Subidas que corren a la vez. Las conversiones van aparte, con el tope del
 * perfil (hasta tres en "Turbo (3 a la vez)"): mientras unos videos convierten
 * los anteriores ya pueden ir subiendo, y cada video nuevo empieza a
 * convertir apenas hay lugar, sin esperar a que termine el anterior.
 */
const MAX_UPLOADS = 3;

/** Trabajos que la cola ya tomo, con la promesa de su etapa en curso. */
const inFlight = new Map<string, Promise<void>>();
/** Trabajos subiendo ahora mismo (como mucho MAX_UPLOADS), con su video. */
const uploading = new Map<string, number>();
/** Trabajos convirtiendo ahora mismo (como mucho el tope del perfil). */
const converting = new Set<string>();
/** Renglones del informe ya abiertos en esta pasada: no se suma otro intento. */
const reportOpened = new Set<string>();
/** Trabajos que convirtieron en esta pasada: su subida no es "sin conversion". */
const convertedNow = new Set<string>();

function openReportRow(job: PublicationJobSnapshot): void {
  if (reportOpened.has(job.id)) return;
  reportOpened.add(job.id);
  // El informe de subidas abre aqui el renglon del trabajo. Si es un
  // reintento no crea otro: suma un intento al que ya estaba.
  uploadReport.openJob(job.id, {
    label: job.label,
    sourcePath: job.filePath ?? null,
    videoId: job.videoId ?? null
  });
}

function forgetPass(id: string): void {
  reportOpened.delete(id);
  convertedNow.delete(id);
}

function handleFailure(job: PublicationJobSnapshot, caught: unknown): void {
  reconnecting.delete(job.id);
  const latest = repo.get(job.id) as PublicationJobSnapshot | null;
  if (latest?.phase === 'cancelled') return;
  const error = caught instanceof Error ? caught.message : String(caught);
  // La subida se desmonto porque el usuario pulso Pausar. El trabajo queda
  // pausado y la cola sigue con los demas.
  if (error === 'paused') {
    update(job.id, { phase: 'paused', pausedFrom: 'uploading', percent: null, etaSec: null, error: null }, true);
    // El renglon del informe queda abierto a proposito: la subida se reanuda
    // sobre el mismo trabajo y se cerrara cuando termine.
    return;
  }
  update(job.id, { phase: 'error', error, etaSec: null }, true);
  uploadReport.markError(job.id, error);
}

/**
 * Convierte un trabajo y lo devuelve a la cola con su video listo.
 *
 * No sube aqui mismo: si los cupos de subida estan ocupados, el trabajo espera
 * su turno en la cola (con el video ya convertido) y la conversion queda libre
 * para el siguiente.
 */
async function convertStage(job: PublicationJobSnapshot): Promise<void> {
  let handedOff = false;
  try {
    openReportRow(job);
    if (!job.filePath || !isReadableSource(job.filePath)) {
      if (!job.filePath) throw new Error('No se encontró el video que se debe publicar.');
      throw new Error(missingSourceMessage(job.filePath));
    }
    update(job.id, { phase: 'converting', percent: null, etaSec: null, error: null }, true);
    uploadReport.markConvertStart(job.id);
    const converted = await convertFile(job.filePath);
    const latest = repo.get(job.id) as PublicationJobSnapshot | null;
    if (!latest || latest.phase === 'cancelled') return;
    if (!converted.success || !converted.videoId) {
      throw new Error(converted.success ? 'La conversión no creó un registro local.' : converted.error);
    }
    uploadReport.markConvertEnd(job.id, {
      videoId: converted.videoId,
      reused: converted.reused === true,
      backendId: converted.backendId,
      backendLabel: converted.backendLabel,
      usedCopy: converted.usedCopy,
      profile: converted.resourceProfile ?? null,
      cpuBudget: converted.cpuBudget ?? null,
      accelerated: converted.accelerated ?? null
    });
    convertedNow.add(job.id);
    // De vuelta a la cola con el video ya convertido: la siguiente vuelta del
    // despachador lo manda a subir en cuanto haya cupo.
    update(job.id, { phase: 'queued', videoId: converted.videoId, percent: null, etaSec: null }, true);
    handedOff = true;
  } catch (caught) {
    handleFailure(job, caught);
  } finally {
    if (!handedOff) forgetPass(job.id);
  }
}

/** Sube un trabajo cuyo video ya esta convertido. */
async function uploadStage(job: PublicationJobSnapshot, videoId: number): Promise<void> {
  try {
    openReportRow(job);
    // Ya habia un video convertido: este trabajo no gasto tiempo de
    // conversion, y el informe debe decirlo en vez de inventarlo.
    if (!convertedNow.has(job.id)) uploadReport.markConvertSkipped(job.id, videoId);
    if (job.videoId !== videoId) update(job.id, { videoId }, true);
    const eta = createUploadEta();
    const uploaded = await uploadVideo({
      videoId,
      ...job.options,
      resumeVersionId: job.versionId ?? null
    }, null, (progress: UploadProgress) => {
      // Mientras espera la red no hay estimacion honesta posible.
      const etaSec = reconnecting.has(job.id) ? null : eta.sample(progress.uploadedBytes, progress.totalBytes);
      update(job.id, { percent: progress.percent ?? null, etaSec });
    }, () => {
      // Solo se anuncia "Subiendo" cuando el control ya existe. De ese
      // modo el botón Pausar nunca aparece antes de poder actuar.
      update(job.id, { phase: 'uploading', videoId, percent: 0, etaSec: null }, true);
      uploadReport.markUploadStart(job.id);
    }, (reserved: string) => {
      // Asset reservado en el servidor. Se guarda ya para que un reintento
      // suba una version mas sobre este asset en vez de crear otro: asi es
      // como un video pausado y reanudado terminaba publicado dos veces.
      update(job.id, { assetId: reserved }, true);
    }, (version: string) => {
      // Version abierta en el servidor. Se guarda antes de subir un solo
      // byte para que un reintento la retome: el identificador de la version
      // forma parte de la ruta remota, asi que abrir otra dejaria
      // inalcanzable todo lo que ya se habia subido.
      update(job.id, { versionId: version }, true);
    }, (online: boolean) => {
      // La velocidad de antes del corte ya no dice nada del ritmo al volver.
      eta.reset();
      if (!online) update(job.id, { etaSec: null });
      setReconnecting(job.id, !online);
    });
    reconnecting.delete(job.id);
    if ((repo.get(job.id) as PublicationJobSnapshot | null)?.phase === 'cancelled') {
      // Se cancelo mientras el servidor cerraba la version: la subida
      // termino igual, pero el usuario dijo que no la queria. Se descarta
      // (el servidor acepta borrar una version recien cerrada) para que no
      // quede publicada ni con enlace.
      void freeframeService.discardVersion(uploaded.versionId);
      return;
    }
    // La version ya se cerro al completarse: conservarla haria que un
    // reintento intentara reanudar algo terminado.
    update(job.id, { phase: 'done', percent: 100, etaSec: null, upload: uploaded, versionId: null }, true);
    uploadReport.markDone(job.id, {
      totalFiles: uploaded.totalFiles,
      totalBytes: uploaded.totalBytes
    });
  } catch (caught) {
    handleFailure(job, caught);
  } finally {
    forgetPass(job.id);
  }
}

function track(id: string, stage: () => Promise<void>, release: () => void): void {
  const run = stage().finally(() => {
    release();
    inFlight.delete(id);
    pump();
  });
  inFlight.set(id, run);
}

/**
 * Reparte los trabajos en cola entre la conversion y las subidas.
 *
 * Recorre la cola en orden y arranca todo lo que tenga cupo: los videos por
 * convertir mientras quede lugar segun el perfil, y los que ya tienen su video
 * listo mientras queden cupos de subida. Se llama cada vez que algo cambia
 * (un trabajo nuevo, uno que termina, uno que se reanuda).
 */
function pump(): void {
  if (stopped) return;
  for (const job of repo.list() as PublicationJobSnapshot[]) {
    if (stopped) return;
    if (job.phase !== 'queued' || inFlight.has(job.id)) continue;
    const videoId = resolveVideoId(job);
    if (videoId) {
      if (uploading.size >= MAX_UPLOADS) continue;
      // El mismo video publicado en dos carpetas comparte conversion: el
      // servicio de subidas no admite dos a la vez del mismo, asi que el
      // segundo espera a que termine el primero en vez de fallar.
      if ([...uploading.values()].includes(videoId)) continue;
      uploading.set(job.id, videoId);
      track(job.id, () => uploadStage(job, videoId), () => { uploading.delete(job.id); });
    } else if (!job.filePath || !isReadableSource(job.filePath)) {
      // Sin origen y sin conversion previa no hay nada que esperar: falla ya,
      // sin ocupar el turno de conversion.
      track(job.id, () => convertStage(job), () => undefined);
    } else if (converting.size < conversionLimit()) {
      converting.add(job.id);
      track(job.id, () => convertStage(job), () => { converting.delete(job.id); });
    }
  }
  // `processing` resuelve cuando ya no queda nada en curso: el cierre de la
  // app lo espera para no cortar una etapa a medio escribir.
  if (!processing && inFlight.size > 0) processing = settle();
}

/** Espera a que no quede ninguna etapa en curso. */
async function settle(): Promise<void> {
  while (inFlight.size > 0) await Promise.allSettled([...inFlight.values()]);
  // Se suelta en el mismo paso en que se comprueba que no queda nada: asi una
  // etapa que arranque justo despues abre su propia espera.
  processing = null;
}

async function processQueue(): Promise<void> {
  pump();
  await (processing ?? Promise.resolve());
}

function startQueue(): void {
  pump();
}

function enqueue(items: PublicationJobInput[]): PublicationJobSnapshot[] {
  const normalized = items.map((item) => ({
    ...item,
    id: item.id || `publication-${Date.now()}-${crypto.randomUUID()}`,
    label: String(item.label || path.basename(item.filePath || '') || 'Video'),
    options: item.options || {}
  }));
  repo.insertMany(normalized);
  broadcast(true);
  startQueue();
  // Se devuelve la cola COMPLETA, no solo lo que se acaba de insertar: la
  // interfaz usa esta respuesta como estado y con el fragmento borraba de
  // pantalla los trabajos que ya estaban esperando.
  return snapshots();
}

function cancel(id: string): boolean {
  const job = repo.get(id) as PublicationJobSnapshot | null;
  if (!job || !['queued', 'paused', 'converting', 'uploading'].includes(job.phase)) return false;
  const activePhase = job.phase === 'paused' ? job.pausedFrom : job.phase;
  // La version se descarta: al cancelar, la subida la aborta en el servidor y
  // una version cerrada ya no se puede reanudar. Guardarla haria que un
  // reintento posterior intentara continuar algo que ya no existe.
  update(id, { phase: 'cancelled', etaSec: null, pausedFrom: null, versionId: null }, true);
  uploadReport.markCancelled(id);
  if (activePhase === 'converting' && job.filePath) conversionJobs.cancel(job.filePath);
  const control = activePhase === 'uploading' && job.videoId ? freeframeService.active.get(job.videoId) : null;
  if (control) {
    // La subida en vuelo descarta su version al cortarse.
    control.cancelled = true;
    control.abort?.();
  } else if (job.versionId) {
    // Pausado, en cola tras un fallo o recuperado tras cerrar la app: no hay
    // subida viva que limpie, asi que la version abierta se descarta aqui
    // para no dejar sus segmentos en el bucket.
    void freeframeService.discardVersion(job.versionId);
  }
  return true;
}

function cancelAll(): number {
  let count = 0;
  for (const job of snapshots()) if (cancel(job.id)) count += 1;
  return count;
}

function pause(id: string, paused: boolean): boolean | null {
  const job = repo.get(id) as PublicationJobSnapshot | null;
  if (!job) return false;
  if (paused && (job.phase === 'queued' || job.phase === 'uploading')) {
    if (job.phase === 'uploading' && job.videoId) {
      const control = freeframeService.active.get(job.videoId);
      // Si el control ya no existe la subida termino sola: no hay nada que
      // pausar, pero la fila se marca igual para que el estado sea coherente.
      if (control) control.paused = true;
    }
    update(id, { phase: 'paused', pausedFrom: job.phase, etaSec: null }, true);
    return true;
  }
  if (!paused && job.phase === 'paused' && job.pausedFrom) {
    // Reanudar NUNCA depende de que el control siga vivo en memoria. Antes se
    // exigia, y un trabajo cuya subida ya se habia desmontado se quedaba
    // clavado en "Pausado" para siempre: el boton no hacia nada.
    // Todo vuelve a la cola; si ya habia un asset reservado, el trabajo lo
    // reutiliza y sube una version mas en lugar de duplicar el video.
    if (job.videoId) {
      const control = freeframeService.active.get(job.videoId);
      if (control) control.paused = false;
    }
    update(id, { phase: 'queued', pausedFrom: null, percent: null, etaSec: null, error: null }, true);
    startQueue();
    return true;
  }
  return null;
}

/**
 * Devuelve a la cola un trabajo que fallo.
 *
 * Conserva todo lo que ya se hizo: el video convertido (`videoId`), el asset
 * reservado (`assetId`) y la version que el servidor dejo abierta
 * (`versionId`). Asi el reintento no vuelve a convertir, no publica un segundo
 * video y no reenvia los segmentos que ya llegaron al bucket.
 *
 * Solo actua sobre un trabajo en `error`. Reintentar cualquier otra fase seria
 * un error de la interfaz, no una orden valida: un trabajo en cola ya va a
 * correr, uno pausado se reanuda, y uno completado o cancelado no se toca.
 *
 * Se rechaza tambien si el video sigue teniendo una subida viva en memoria:
 * el servicio de subidas no admite dos a la vez para el mismo video y el
 * reintento fallaria de inmediato dejando la fila peor que antes.
 */
function retry(id: string): boolean {
  const job = repo.get(id) as PublicationJobSnapshot | null;
  if (!job || job.phase !== 'error') return false;
  if (job.videoId && freeframeService.active.has(job.videoId)) return false;

  update(id, {
    phase: 'queued',
    pausedFrom: null,
    percent: null,
    etaSec: null,
    error: null
  }, true);
  startQueue();
  return true;
}

/** Reactiva la cola: se llama al registrar los handlers. */
function start(): void {
  stopped = false;
  shutdownPromise = null;
  if (!unsubscribeConversions) unsubscribeConversions = conversionJobs.subscribe(onConversions);
  jobHeartbeat.start(snapshots);
  // Descartes que quedaron pendientes por falta de red en la sesion anterior.
  void freeframeService.retryPendingDiscards();
  startQueue();
}

function resumeAll(): number {
  const resumed = repo.resumeAll();
  broadcast(true);
  if (resumed > 0) startQueue();
  return resumed;
}

function clearTerminal(): number {
  // Un trabajo fallido conserva su version para poder reintentarlo. Si el
  // usuario lo quita de la lista ya no habra reintento: se descarta en el
  // servidor para que sus segmentos no queden huerfanos.
  for (const job of snapshots()) {
    if (job.phase === 'error' && job.versionId) void freeframeService.discardVersion(job.versionId);
  }
  const cleared = repo.clearTerminal();
  broadcast(true);
  return cleared;
}

/**
 * Recupera la cola tras un cierre brusco.
 *
 * Se llama al arrancar, justo despues de abrir la base. Ademas de devolver los
 * trabajos detenidos, cierra los renglones del informe que quedaron a medias y
 * vuelca al TXT los que terminaron pero no llegaron a escribirse.
 */
function recover(): number {
  const recovered = repo.recoverInterrupted() as number;
  const flushed = uploadReport.flushPending() as number;
  if (flushed > 0) console.log(`[subidas] ${flushed} renglon(es) pendientes escritos en subidas.txt`);
  return recovered;
}

/** Revela `subidas.txt` en el explorador de archivos. */
function openReport(): Promise<string> { return uploadReport.openReportFile(); }

function sendSnapshot(): void { broadcast(true); }
async function shutdown(): Promise<void> {
  if (shutdownPromise) return shutdownPromise;
  shutdownPromise = (async () => {
    stopped = true;
    if (broadcastTimer) {
      clearTimeout(broadcastTimer);
      broadcastTimer = null;
    }
    unsubscribeConversions?.();
    unsubscribeConversions = null;
    jobHeartbeat.stop();
    try { repo.prepareForShutdown(); } catch { /* La base puede no haber abierto. */ }
    conversionJobs.cancelAll();
    // Cerrar pausa: la subida sigue al volver a abrir la app.
    freeframeService.pauseAll();
    await (processing ?? Promise.resolve());
  })();
  return shutdownPromise;
}

module.exports = {
  start,
  snapshots,
  enqueue,
  cancel,
  cancelAll,
  pause,
  retry,
  resumeAll,
  clearTerminal,
  recover,
  openReport,
  sendSnapshot,
  shutdown,
  processQueue
};
