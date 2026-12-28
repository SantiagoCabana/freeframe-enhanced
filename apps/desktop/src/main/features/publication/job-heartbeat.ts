'use strict';

const freeframeService = require('../freeframe/freeframe.service');
import type { PublicationJobSnapshot } from '../../../shared/contracts/index.js';

/**
 * Cuenta a FreeFrame lo que este equipo esta convirtiendo y subiendo.
 *
 * Al publicar desde la aplicacion, la conversion y la subida ocurren en la
 * maquina del usuario y pueden durar horas. Para el resto del equipo eso era
 * invisible: no habia forma de distinguir un video en camino de uno que nadie
 * empezo, y quien lo estaba haciendo tenia que avisar a mano. Peor aun, una
 * subida cortada por un reinicio se veia igual que una en marcha.
 *
 * El informe se manda ENTERO en cada latido, nunca como diferencia. Un latido
 * que se pierde por un corte de red no deja la vista desfasada: lo corrige el
 * siguiente. Y un trabajo que desaparece del informe es uno que salio de la
 * cola, asi que el servidor lo retira.
 *
 * Nada de esto es critico: si el informe falla, la conversion y la subida
 * siguen igual. Por eso los errores no se muestran al usuario ni se registran
 * en el historial — seria ruido sobre algo que solo afecta a lo que otros ven.
 */

/** Cada cuanto se informa mientras queda trabajo. El servidor da por
 *  interrumpido lo que lleva 60 s sin noticias, asi que esto tolera dos
 *  latidos perdidos antes de que el panel lo marque. */
const BEAT_MS = 15000;

/** Las fases de la cola local traducidas a lo que el resto del equipo necesita
 *  saber. En cola y en pausa son lo mismo visto desde fuera: el archivo espera
 *  y no le esta pasando nada. */
const PHASES: Record<string, string> = {
  queued: 'waiting',
  paused: 'waiting',
  converting: 'converting',
  uploading: 'uploading',
  done: 'done',
  error: 'failed',
  cancelled: 'cancelled'
};

/** Un trabajo terminado se informa una vez para cerrar la fila; seguir
 *  latiendo por el no aporta nada. */
const TERMINAL = new Set(['done', 'failed', 'cancelled']);

let timer: NodeJS.Timeout | null = null;
let sending = false;
// Un cambio que llega mientras otro informe va en camino no se descarta: se
// recuerda y se manda al terminar. Antes esperaba al siguiente latido (15 s) y
// la web veia "cancelado" o "fallo" con ese retraso.
let pending = false;
let listJobs: (() => PublicationJobSnapshot[]) | null = null;
let lastPayload = '';

function clamp(value: unknown, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.min(Math.round(value * 100) / 100, max);
}

/**
 * Convierte la cola local en el informe del servidor.
 *
 * Solo entran los trabajos con proyecto: sin el, el servidor no sabria quien
 * puede verlos. Y solo los del proyecto de la sesion actual, porque el permiso
 * se comprueba por proyecto y mandar los de otro solo provocaria un 403 que
 * descartaria el informe completo.
 */
function buildReport(jobs: PublicationJobSnapshot[]): Record<string, unknown>[] {
  const report: Record<string, unknown>[] = [];
  for (const job of jobs) {
    const projectId = job.options?.projectId;
    if (!projectId) continue;
    const phase = PHASES[job.phase];
    if (!phase) continue;
    report.push({
      client_job_id: job.id,
      project_id: projectId,
      // La web muestra "Proyecto › Carpeta": sin carpeta es la raiz.
      folder_id: job.options?.folderId || null,
      label: (job.label || 'Video').slice(0, 255),
      phase,
      percent: clamp(job.percent, 100),
      eta_sec: job.etaSec == null ? null : clamp(job.etaSec, 60 * 60 * 24 * 7),
      asset_id: job.options?.assetId || null,
      version_id: job.versionId || null,
      error: job.error ? String(job.error).slice(0, 500) : null
    });
    if (report.length >= 200) break;
  }
  return report;
}

/** True mientras haya algo que contar, para no latir con la cola vacia. */
function hasWork(jobs: PublicationJobSnapshot[]): boolean {
  return jobs.some((job) => !TERMINAL.has(PHASES[job.phase] || ''));
}

async function beat(): Promise<void> {
  if (!listJobs) return;
  if (sending) {
    pending = true;
    return;
  }
  pending = false;
  // Sin sesion no hay a quien informar, y pedirla provocaria un 401 inutil.
  if (!freeframeService.hasSession()) return;

  const jobs = listJobs();
  const report = buildReport(jobs);
  const payload = JSON.stringify(report);
  // Con la cola quieta y ya informada no hace falta repetir: el servidor solo
  // necesita saber que el trabajo sigue vivo, y para eso basta un latido por
  // ciclo. Pero si hay trabajo activo si se repite, porque ese silencio es
  // justo lo que el panel interpreta como "interrumpido".
  if (payload === lastPayload && !hasWork(jobs)) return;

  sending = true;
  try {
    await freeframeService.reportJobs(report);
    lastPayload = payload;
  } catch (caught) {
    // Que el resto del equipo no vea el avance no puede afectar al trabajo en
    // curso. Se reintenta en el siguiente latido.
    console.warn('[procesos] No se pudo informar la cola:', (caught as Error)?.message || caught);
    lastPayload = '';
  } finally {
    sending = false;
  }
  if (pending) void beat();
}

/**
 * Arranca el latido. `jobs` es la funcion que devuelve la cola actual.
 *
 * El temporizador no retiene el proceso vivo (`unref`): el informe no debe
 * impedir que la aplicacion cierre.
 */
function start(jobs: () => PublicationJobSnapshot[]): void {
  listJobs = jobs;
  if (timer) return;
  timer = setInterval(() => { void beat(); }, BEAT_MS);
  timer.unref?.();
  void beat();
}

/** Informa en el acto, sin esperar al siguiente ciclo. Se llama cuando la cola
 *  cambia de fase, que es lo que de verdad interesa ver al otro lado. */
function nudge(): void {
  void beat();
}

function stop(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  listJobs = null;
  lastPayload = '';
  pending = false;
}

module.exports = { start, stop, nudge, buildReport, hasWork, BEAT_MS, PHASES };
