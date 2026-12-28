'use strict';

const fs = require('fs');

const api = require('./api');
const session = require('./session');
const uploader = require('./uploader');
const serverConfig = require('../../core/server-config');
const videosRepo = require('../../core/db/videos.repo');
const uploadsRepo = require('../../core/db/uploads.repo');
const preferencesRepo = require('../../core/db/preferences.repo');
const { VIDEO_STATUS } = require('../../core/db/schema');
const activityLog = require('../../core/activity-log');
const incidentMonitor = require('../../core/incident-monitor');
const powerGuard = require('../../core/power-guard');
const { ensureThumbnail } = require('../../core/ffmpeg/thumbnail');
const { ensurePublicAssetShare } = require('./auto-share');
import type { WebContents } from 'electron';
import type { VideoId } from '../../../shared/contracts/index.js';
import type { ShareSummary } from '../../../shared/contracts/index.js';

export interface UploadControl {
  cancelled: boolean;
  paused?: boolean;
  signal?: AbortSignal;
  abort?: () => void;
}

export interface ServiceError extends Error {
  status?: number;
}

export interface UploadPayload {
  videoId: VideoId;
  projectId?: string | null;
  folderId?: string | null;
  title?: string;
  assetId?: string | null;
  /**
   * Version que quedo abierta en un intento anterior. Permite que un reintento
   * continue la subida en vez de reenviar los miles de segmentos que ya
   * llegaron al bucket.
   */
  resumeVersionId?: string | null;
}

export interface UploadProgressPayload {
  phase: 'preparing' | 'uploading' | 'finishing' | 'done';
  totalFiles: number;
  totalBytes: number;
  uploadedFiles: number;
  uploadedBytes: number;
  percent?: number;
}

function serviceError(caught: unknown): ServiceError {
  return caught instanceof Error
    ? caught as ServiceError
    : Object.assign(new Error(String(caught)), { status: 0 });
}

/**
 * Subidas a FreeFrame.
 *
 * La cola sube hasta tres videos a la vez, cada uno con su propio control para
 * pausar o cancelar. El ancho de banda no se multiplica: el uploader reparte un
 * tope comun de peticiones entre todas las subidas en curso.
 */

// Subidas activas: videoId -> objeto de control con la bandera de cancelacion.
const active = new Map<VideoId, UploadControl>();

function sendTo(sender: WebContents | null | undefined, channel: string, payload: unknown): void {
  if (!sender || sender.isDestroyed()) return;
  sender.send(channel, payload);
}

/** Envuelve todo en {ok, data, error} para que un fallo no tumbe el renderer. */
function guard<T>(operation: () => Promise<T>, fallback: T | null = null, incidentKind: string | null = 'API de FreeFrame') {
  return operation().then(
    (data) => {
      if (incidentKind) incidentMonitor.recordSuccess(incidentKind);
      return { ok: true, data };
    },
    (caught: unknown) => {
      const error = serviceError(caught);
      console.error('[freeframe]', error.message);
      // Un error sin respuesta tambien puede ser la conexion local del usuario.
      // Solo un 5xx confirma que FreeFrame respondio pero esta fallando.
      if (incidentKind && (error.status ?? 0) >= 500) {
        incidentMonitor.recordFailure(incidentKind, error.message);
      } else if (incidentKind) {
        incidentMonitor.reset(incidentKind);
      }
      return { ok: false, error: error.message, data: fallback };
    }
  );
}

/** Datos publicos de la sesion. Los tokens nunca cruzan al renderer. */
function publicSession() {
  const current = session.get();
  if (!current) return null;

  return {
    email: current.email,
    userName: current.userName || null,
    projectId: current.projectId || null,
    projectName: current.projectName || null,
    persisted: session.canEncrypt()
  };
}

/**
 * Puerta de entrada para el resto de la aplicacion: dice si hay sesion sin
 * exponer la sesion misma, de modo que nadie fuera de esta feature necesite
 * conocer el modulo que la guarda.
 */
function hasSession(): boolean {
  return Boolean(session.get());
}

/**
 * Informa a FreeFrame de la cola de publicacion de este equipo.
 *
 * Es el unico camino por el que la feature de publicacion habla con la API, y
 * va sin `guard`: un informe que falla no es un incidente que haya que mostrar
 * ni registrar, solo un latido perdido que el siguiente corrige.
 */
function reportJobs(jobs: unknown[]) {
  return api.reportDesktopJobs(jobs);
}

/**
 * Reparacion del vinculo entre los videos locales y los que ya estan en
 * FreeFrame. Se expone aqui para que otras features la pidan sin alcanzar el
 * reconciliador por dentro.
 */
function reconcile() {
  return require('./reconciler').reconcile();
}

async function uploadVideo({ videoId, projectId, folderId, title, assetId, resumeVersionId }: UploadPayload,
  sender: WebContents | null = null,
  onProgress?: (progress: UploadProgressPayload) => void,
  onReady?: () => void,
  onReserved?: (assetId: string) => void,
  onVersionOpen?: (versionId: string) => void,
  onConnection?: (online: boolean) => void) {
    if (active.has(videoId)) {
      throw new Error('Ese video ya se esta subiendo.');
    }

    const current = session.get();
    if (!current) throw new Error('Inicia sesion en FreeFrame antes de subir.');

    const target = projectId || current.projectId;
    if (!target) throw new Error('Elige un proyecto de destino.');

    const video = videosRepo.getVideo(videoId);
    if (!video) throw new Error('El video no esta en la biblioteca.');
    if (video.status !== VIDEO_STATUS.DONE) throw new Error('Solo se pueden subir videos convertidos.');
    if (!video.outputDir || !fs.existsSync(video.outputDir)) {
      throw new Error('La carpeta del video ya no existe. Vuelve a convertirlo.');
    }

    const publicationId = uploadsRepo.markQueued(videoId, target, folderId || null);
    const controller = new AbortController();
    const control: UploadControl = {
      cancelled: false,
      signal: controller.signal,
      abort: () => controller.abort()
    };
    active.set(videoId, control);
    // Subir varios gigas puede durar mas que el tiempo de inactividad del
    // sistema, y con la ventana minimizada nada cuenta como actividad: sin
    // esto Windows suspendia el equipo a mitad de la subida.
    powerGuard.retain(`upload:${videoId}`);
    let lastPersisted = -1;

    try {
      onReady?.();
      const image = await ensureThumbnail({ outputDir: video.outputDir, sourcePath: video.sourcePath });
      if (!image.success) activityLog.warning('Portada', `Se publicará ${video.title} sin portada.`, image.error);
      const result = await uploader.uploadHlsFolder({
        outputDir: video.outputDir,
        projectId: target,
        folderId: folderId || null,
        assetId: assetId || null,
        resumeVersionId: resumeVersionId || null,
        control,
        onReserved: (reserved: string) => onReserved?.(reserved),
        onVersionOpen: (version: string) => onVersionOpen?.(version),
        // Un corte de red no es un fallo: la subida espera y sigue sola. Queda
        // en el historial para poder explicar despues por que tardo.
        onConnection: (state: 'offline' | 'online', detail?: string) => {
          if (state === 'offline') {
            activityLog.warning('Subidas', `Se perdió la conexión mientras se subía ${video.title}.`,
              'La subida se reanudará sola cuando vuelva la conexión.', detail ? { motivo: detail } : null);
          } else {
            activityLog.info('Subidas', `Se recuperó la conexión: continúa la subida de ${video.title}.`);
          }
          onConnection?.(state === 'online');
        },
        discard: (version: string) => discardVersion(version),
        metadata: {
          title: String(title || video.title).trim(),
          originalFilename: video.sourcePath,
          durationSec: video.durationSec,
          width: video.width,
          height: video.height,
          renditions: video.renditions
        },
        onProgress: (progress: UploadProgressPayload) => {
          onProgress?.(progress);
          sendTo(sender, 'ff:uploadProgress', { videoId, ...progress });
          const percent = progress.percent ?? 0;
          if (percent - lastPersisted >= 5 || percent === 100) {
            lastPersisted = percent;
            try { uploadsRepo.markUploading(publicationId, percent); }
            catch (dbError) { console.error('[db] progreso de subida:', serviceError(dbError).message); }
          }
        }
      });
      const webUrl = webUrlForSession();
      const remoteUrl = webUrl ? `${webUrl}/projects/${target}/assets/${result.assetId}` : null;
      uploadsRepo.markDone(publicationId, { ...result, remoteUrl });
      let share: ShareSummary | null = null;
      let shareWarning: string | undefined;
      try {
        const suppressed = preferencesRepo.get(`freeframe.shareSuppressed:${result.assetId}`, false) === true;
        // Solo el primer envío de un video crea su enlace; una versión nueva
        // reutiliza el existente y jamás regenera uno eliminado.
        if (!suppressed) {
          share = await ensurePublicAssetShare(api, result.assetId, String(title || video.title).trim(),
            { create: result.isPrivate == null ? !assetId : !result.isPrivate });
        }
      } catch (shareError) {
        shareWarning = `El video se publicó, pero no se pudo generar el enlace público: ${serviceError(shareError).message}`;
        activityLog.warning('Enlaces', `No se pudo generar el enlace público de ${video.title}.`, shareWarning);
      }
      incidentMonitor.recordSuccess('Subidas a FreeFrame');
      activityLog.success('Subidas', `${video.title} fue publicado en FreeFrame.`,
        `${result.totalFiles || 0} archivos · ${result.totalBytes || 0} bytes`);
      const completed = { videoId, publicationId, ...result, share, ...(shareWarning ? { shareWarning } : {}) };
      sendTo(sender, 'ff:uploadDone', completed);
      return completed;
    } catch (caught) {
      const error = serviceError(caught);
      // Pausar no es un fallo: la fila queda tal cual, a medio camino, para
      // que al reanudar se reutilice en vez de abrir otra. Marcarla como
      // error llenaba el historial de fallos que nunca ocurrieron.
      // Al cerrar la app la conexion se corta con `paused` puesto: el error que
      // llega es el del corte, pero sigue siendo una pausa.
      if (!control.cancelled && (error.message === 'paused' || control.paused)) {
        incidentMonitor.reset('Subidas a FreeFrame');
        throw new Error('paused');
      }
      const cancelled = control.cancelled || error.message === 'cancelled';
      const message = cancelled ? 'Subida cancelada.' : error.message;
      uploadsRepo.markError(publicationId, message);
      if (!cancelled) {
        activityLog.error('Subidas', `Falló la subida de ${video.title}.`, message);
        if ((error.status ?? 0) === 0 || (error.status ?? 0) >= 500 || /fetch failed|timeout|ECONN|ENOTFOUND/i.test(message)) {
          incidentMonitor.recordFailure('Subidas a FreeFrame', message);
        } else incidentMonitor.reset('Subidas a FreeFrame');
      } else incidentMonitor.reset('Subidas a FreeFrame');
      sendTo(sender, 'ff:uploadError', { videoId, error: message, cancelled });
      throw new Error(message);
    } finally {
      active.delete(videoId);
      powerGuard.release(`upload:${videoId}`);
    }
}

/**
 * Un servidor adoptado de una sesion antigua no sabe aun su web. Se le
 * pregunta en segundo plano, sin bloquear ni mostrar errores: hasta que
 * responda, "Abrir en FreeFrame" simplemente no aparece.
 */
let learningWeb: Promise<void> | null = null;
function learnWebUrl(current: { apiUrl: string; webUrl: string | null } | null): void {
  if (!current || current.webUrl || learningWeb) return;
  learningWeb = api.probeServer(current.apiUrl)
    .then((probed: { apiUrl: string; webUrl: string | null }) => {
      if (probed.webUrl && serverConfig.apiUrl() === probed.apiUrl) serverConfig.save(probed);
    })
    .catch(() => { /* se vuelve a intentar en la proxima consulta */ })
    .finally(() => { learningWeb = null; });
}

/** Estado de la sesion, validado contra el servidor. */
async function status() {
  const configured = server();
  learnWebUrl(configured);
  const result = await sessionStatus();
  return { ...result, server: server() };
}

async function sessionStatus() {
  let current = session.get();
  if (!current) return { loggedIn: false, canPersist: session.canEncrypt() };

  // Se valida contra el servidor: un refresh token de siete dias puede
  // haber sido invalidado del otro lado (cambio de contrasena, por ejemplo)
  // y mostrar "conectado" seria mentir.
  try {
    const user = await api.me();
    incidentMonitor.recordSuccess('API de FreeFrame');
    const merged = { ...current, userName: user.name || user.email || null };
    session.save(merged);
    return { loggedIn: true, canPersist: session.canEncrypt(), session: publicSession() };
  } catch (caught) {
    const error = serviceError(caught);
    if (error.status === 401) {
      session.clear();
      return { loggedIn: false, canPersist: session.canEncrypt(), expired: true };
    }
    if ((error.status ?? 0) >= 500) incidentMonitor.recordFailure('API de FreeFrame', error.message);
    else incidentMonitor.reset('API de FreeFrame');
    // Sin conexion no se puede afirmar que la sesion murio; se la conserva.
    return {
      loggedIn: true,
      offline: true,
      canPersist: session.canEncrypt(),
      session: publicSession(),
      error: error.message
    };
  }
}

/**
 * Servidor configurado en este equipo.
 *
 * Las instalaciones anteriores traian la direccion fija y no la guardaban:
 * si no hay servidor pero si una sesion, se adopta la direccion de esa sesion
 * para que nadie tenga que configurarlo tras actualizar.
 */
function server(): { apiUrl: string; webUrl: string | null } | null {
  const stored = serverConfig.get();
  if (stored) return stored;
  const legacy = session.get()?.baseUrl;
  if (!legacy) return null;
  try {
    return serverConfig.save({ apiUrl: api.validateServerUrl(legacy), webUrl: null });
  } catch {
    return null;
  }
}

/** Web del servidor de la sesion actual, o null si no se conoce. */
function webUrlForSession(): string | null {
  const current = server();
  const baseUrl = session.get()?.baseUrl;
  if (!current || !baseUrl) return null;
  return api.normalizeBaseUrl(baseUrl) === current.apiUrl ? current.webUrl : null;
}

/**
 * Guarda el servidor tras comprobar que responde como FreeFrame.
 *
 * Cambiar de servidor cierra la sesion: los tokens de uno no valen en otro.
 * La cola y el historial se conservan porque son de este equipo.
 */
async function configureServer(address: string) {
  const probed = await api.probeServer(address);
  const previous = server();
  const changed = !previous || previous.apiUrl !== probed.apiUrl;
  const saved = serverConfig.save(probed);
  if (changed && session.get()) session.clear();
  activityLog.info('Servidor', changed ? 'Se configuró el servidor de FreeFrame.' : 'Se actualizó el servidor de FreeFrame.',
    saved.apiUrl);
  return { server: saved, signedOut: changed };
}

/**
 * La pantalla de acceso solo pide correo y contraseña: el servidor se elige
 * aparte, en Herramientas, y se comprueba antes de guardarlo.
 */
async function login(email: string, password: string) {
  if (!email || !password) throw new Error('Completa el correo y la contrasena.');

  const configured = server();
  if (!configured) throw new Error('Configura el servidor en Herramientas para iniciar sesión.');
  const url = api.validateServerUrl(configured.apiUrl);

  const tokens = await api.login(url, email, password);
  session.save({
    baseUrl: url,
    ingestUrl: url,
    email,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    updatedAt: new Date().toISOString()
  });

  // Se comprueba el servicio de ingesta apenas entra, no al subir: es mejor
  // avisar ahora que despues de convertir un video de una hora.
  const ingestCheck = await api.checkIngestEndpoint(url);

  let user = null;
  try {
    user = await api.me();
    session.save({ ...session.get(), userName: user.name || user.email || null });
  } catch {
    // No es critico: el login ya fue exitoso.
  }

  return {
    session: publicSession(),
    ingestAvailable: ingestCheck.available,
    ingestReason: ingestCheck.reason || null
  };
}

function logout() {
  session.clear();
  return { loggedIn: false };
}

function selectProject(projectId: string, projectName?: string | null) {
  const current = session.get();
  if (!current) throw new Error('No hay sesion activa.');
  session.save({ ...current, projectId, projectName: projectName || null });
  return publicSession();
}

/** Marca una subida en vuelo como cancelada y corta su conexion. */
function cancelUpload(videoId: VideoId) {
  const control = active.get(videoId);
  if (!control) return { cancelled: false };
  control.cancelled = true;
  control.abort?.();
  return { cancelled: true };
}

function pauseUpload(videoId: VideoId, paused: boolean) {
  const control = active.get(videoId);
  if (!control) return { paused: false };
  control.paused = Boolean(paused);
  return { paused: control.paused };
}

function uploadState(videoId: VideoId) {
  return {
    row: uploadsRepo.getByVideo(videoId),
    active: active.has(videoId)
  };
}

/** Cancela todo lo que este en vuelo. */
function cancelAll(): number {
  for (const control of active.values()) {
    control.cancelled = true;
    control.abort?.();
  }
  const count = active.size;
  active.clear();
  return count;
}

/**
 * Corta las subidas en vuelo SIN cancelarlas. Se llama al cerrar la app.
 *
 * Cerrar no es renunciar al video: la version queda abierta en el servidor y
 * al volver a abrir la app la subida continua donde se quedo. Cancelarlas aqui
 * le pedia al servidor que las descartara y al reabrir se empezaba de cero.
 */
function pauseAll(): number {
  for (const control of active.values()) {
    control.paused = true;
    control.abort?.();
  }
  const count = active.size;
  active.clear();
  return count;
}

/**
 * Descarta en el servidor una version que ya no se va a terminar: borra sus
 * archivos del bucket y sus filas. Sin esto, cancelar un trabajo pausado o
 * fallido dejaba los segmentos subidos huerfanos para siempre.
 */
const PENDING_DISCARDS_KEY = 'freeframe.pendingDiscards';
const DISCARD_RETRY_MS = 60_000;
let discardTimer: ReturnType<typeof setTimeout> | null = null;
let discarding: Promise<void> | null = null;

function pendingDiscards(): string[] {
  const stored = preferencesRepo.get(PENDING_DISCARDS_KEY, []);
  return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string' && id.length > 0) : [];
}

function savePendingDiscards(ids: string[]): void {
  try {
    if (ids.length) preferencesRepo.set(PENDING_DISCARDS_KEY, [...new Set(ids)]);
    else preferencesRepo.remove(PENDING_DISCARDS_KEY);
  } catch (error) {
    console.error('[freeframe] no se pudo guardar el descarte pendiente:', serviceError(error).message);
  }
}

function scheduleDiscards(): void {
  if (discardTimer || pendingDiscards().length === 0) return;
  discardTimer = setTimeout(() => {
    discardTimer = null;
    void retryPendingDiscards();
  }, DISCARD_RETRY_MS);
  discardTimer.unref?.();
}

/**
 * Vuelve a pedir al servidor que borre las versiones canceladas que no se
 * pudieron descartar (sin red, app cerrada justo despues de cancelar). Se
 * llama al arrancar y cada minuto mientras quede alguna: hasta que el servidor
 * confirme, esos segmentos siguen ocupando espacio en el bucket.
 */
function retryPendingDiscards(): Promise<void> {
  if (discarding) return discarding;
  discarding = (async () => {
    const ids = pendingDiscards();
    if (ids.length === 0 || !hasSession()) return;
    const left: string[] = [];
    for (const id of ids) {
      if ((await api.discardIngest(id)) === 'retry') left.push(id);
    }
    // Lo que se agrego mientras tanto tambien se conserva.
    const added = pendingDiscards().filter((id) => !ids.includes(id));
    savePendingDiscards([...left, ...added]);
  })().finally(() => {
    discarding = null;
    scheduleDiscards();
  });
  return discarding;
}

/**
 * Descarta en el servidor una version que ya no se va a terminar: borra sus
 * archivos del bucket y sus filas. Sin esto, cancelar un trabajo pausado o
 * fallido dejaba los segmentos subidos huerfanos para siempre.
 *
 * Si no hay red, el pedido queda guardado y se repite solo: cancelar sin
 * conexion no puede dejar archivos olvidados en el bucket.
 */
async function discardVersion(versionId: string | null | undefined): Promise<boolean> {
  if (!versionId) return false;
  const outcome = await api.discardIngest(versionId);
  if (outcome === 'retry') {
    savePendingDiscards([...pendingDiscards(), versionId]);
    scheduleDiscards();
  }
  return outcome === 'discarded';
}

module.exports = {
  guard,
  serviceError,
  publicSession,
  hasSession,
  reportJobs,
  reconcile,
  status,
  server,
  webUrlForSession,
  configureServer,
  login,
  logout,
  selectProject,
  uploadVideo,
  cancelUpload,
  pauseUpload,
  uploadState,
  cancelAll,
  pauseAll,
  discardVersion,
  retryPendingDiscards,
  active
};
