'use strict';

/**
 * Informe de subidas en texto plano: `Documentos/FreeFrame-desktop/subidas.txt`.
 *
 * Es hermano de `errores.txt`, pero resuelve un problema distinto. Un error
 * nace y muere en el mismo instante, asi que basta con volcarlo al archivo. Una
 * subida, en cambio, tiene cuatro marcas de tiempo que ocurren en minutos (a
 * veces horas) diferentes: empieza la conversion, termina la conversion,
 * empieza la subida, termina la subida. Por eso las marcas se sellan en la base
 * mientras el trabajo avanza y solo al terminar se escribe el renglon completo.
 *
 * Si la aplicacion se cierra a media subida, el renglon a medio llenar sigue en
 * la base y se publica en el siguiente arranque marcado como interrumpido.
 *
 * Reglas del archivo, iguales a las de `errores.txt`:
 * - SIEMPRE un solo archivo. Nada de `subidas.1.txt`, `.bak` ni temporales.
 * - Al llegar al tope se recorta lo mas antiguo y se conserva este mismo
 *   archivo.
 * - Cada renglon empieza con `[` en la primera columna: ese es el marcador que
 *   usa el recorte para no dejar un bloque partido por la mitad.
 * - Las claves y firmas de las URLs se ocultan a proposito.
 */

const { app, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const reportsRepo = require('../../core/db/upload-reports.repo');

import type { UploadReportRecord } from '../../../shared/contracts/index.js';

const REPORT_DIR = 'FreeFrame-desktop';
const REPORT_FILE = 'subidas.txt';
const TEXT_MAX_BYTES = 512 * 1024;
const TEXT_KEEP_BYTES = 320 * 1024;
/** Dias que se guarda un renglon ya publicado antes de limpiarlo de la base. */
const KEEP_DAYS = 90;

const TEXT_HEADER = [
  '# Subidas de FreeFrame-desktop',
  '# Un renglon por video: horas de conversion y subida, tiempo y recursos.',
  '# Archivo unico: al llegar al tope se recorta lo mas antiguo y se conserva',
  '# este mismo archivo. No se generan copias ni versiones anteriores.',
  '# Las claves, tokens y firmas de las URLs aparecen como [OCULTO] a proposito.',
  ''
].join('\n');

const OUTCOME_LABEL: Record<NonNullable<UploadReportRecord['outcome']>, string> = {
  done: 'subida completada',
  error: 'fallo',
  cancelled: 'cancelado',
  interrupted: 'interrumpido (la aplicacion se cerro)'
};

function reportPath(): string {
  return path.join(app.getPath('documents'), REPORT_DIR, REPORT_FILE);
}

/** Oculta claves y firmas. Copia de la regla de `activity-log`. */
function sanitize(value: unknown, fallback = ''): string {
  const text = String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .replace(/([?&](?:key|token|signature|x-amz-signature|access_token)=)[^&\s]+/gi, '$1[OCULTO]')
    .replace(/(bearer\s+)[a-z0-9._~-]+/gi, '$1[OCULTO]')
    .replace(/(https?:\/\/[^\s?#]+)\?[^\s]+/gi, '$1?[PARAMETROS OCULTOS]');
  return text || fallback;
}

function formatLocalTime(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  const pad = (v: number) => String(v).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** Solo la hora, para las marcas que ya van bajo una fecha. */
function formatClock(iso: string | null): string {
  const full = formatLocalTime(iso);
  return full.length > 11 ? full.slice(11) : full;
}

function elapsedSeconds(from: string | null, to: string | null): number | null {
  if (!from || !to) return null;
  const start = new Date(from).getTime();
  const end = new Date(to).getTime();
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  return Math.round((end - start) / 1000);
}

/**
 * Duracion en palabras, con los minutos siempre visibles.
 *
 * El informe se lee para saber "cuanto tardo", asi que una subida de hora y
 * media se escribe "1 h 32 min" y no "5520 s".
 */
function formatDuration(seconds: number | null): string {
  if (seconds === null) return 'sin dato';
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const restMin = minutes % 60;
  return restMin ? `${hours} h ${restMin} min` : `${hours} h`;
}

/** Líneas de conversion: tiempos, o el aviso de que se reutilizo. */
function convertLines(record: UploadReportRecord): string[] {
  if (record.convertReused) {
    return ['  Conversion: reutilizada (el video ya estaba convertido en esta maquina)'];
  }
  if (!record.convertStartedAt) {
    return ['  Conversion: no se llego a iniciar'];
  }
  const seconds = elapsedSeconds(record.convertStartedAt, record.convertEndedAt);
  if (!record.convertEndedAt) {
    return [`  Conversion: empezo ${formatClock(record.convertStartedAt)} y no termino`];
  }
  return [
    `  Conversion: ${formatClock(record.convertStartedAt)} \u2192 ${formatClock(record.convertEndedAt)}`
      + `  (${formatDuration(seconds)})`
  ];
}

function uploadLines(record: UploadReportRecord): string[] {
  if (!record.uploadStartedAt) {
    return ['  Subida: no se llego a iniciar (conversion sin publicar)'];
  }
  if (!record.uploadEndedAt) {
    return [`  Subida: empezo ${formatClock(record.uploadStartedAt)} y no termino`];
  }
  const seconds = elapsedSeconds(record.uploadStartedAt, record.uploadEndedAt);
  const minutes = seconds === null ? null : Math.round((seconds / 60) * 10) / 10;
  const total = `  Subida: ${formatClock(record.uploadStartedAt)} \u2192 `
    + `${formatClock(record.uploadEndedAt)}  (${formatDuration(seconds)}`
    + (minutes === null ? '' : ` = ${minutes} min`)
    + ')';
  return [total];
}

/**
 * Recursos en un solo renglon: con que se codifico y cuanto se le dejo usar.
 *
 * Tarjeta de video y presupuesto de CPU van juntos a proposito. Son la misma
 * pregunta ("con que recursos se hizo esto") y leerlos en dos lineas separadas
 * obligaba a recomponerlos mentalmente.
 */
function resourceLines(record: UploadReportRecord): string[] {
  const parts: string[] = [];
  if (record.backendLabel || record.backendId) {
    parts.push(sanitize(record.backendLabel ?? record.backendId, 'sin dato'));
  }
  if (record.accelerated !== null) {
    parts.push(record.accelerated ? 'acelerado por hardware' : 'por CPU');
  }
  if (record.usedCopy) parts.push('sin recodificar (copia directa)');
  if (record.profile) parts.push(`perfil ${sanitize(record.profile)}`);
  if (record.cpuBudget !== null) parts.push(`${record.cpuBudget} hilos de CPU`);
  return parts.length ? [`  Recursos: ${parts.join(' \u00b7 ')}`] : [];
}

/** Arma el bloque de texto de un renglon terminado. */
function formatEntry(record: UploadReportRecord): string {
  const stamp = record.uploadEndedAt ?? record.convertEndedAt ?? record.updatedAt;
  const outcome = record.outcome ? OUTCOME_LABEL[record.outcome] : 'sin terminar';
  // La fecha va sola en la cabecera y el nombre debajo: el nombre de un video
  // es largo y pegado a la fecha dejaba la columna ilegible.
  const lines: string[] = [
    `[${formatLocalTime(stamp)}]`,
    `  Video: ${sanitize(record.label, 'video sin nombre')}`
  ];
  lines.push(...convertLines(record));
  lines.push(...uploadLines(record));

  const totalSeconds = elapsedSeconds(
    record.convertStartedAt ?? record.uploadStartedAt,
    record.uploadEndedAt ?? record.convertEndedAt
  );
  if (totalSeconds !== null) {
    lines.push(`  Tiempo total: ${formatDuration(totalSeconds)}`);
  }
  lines.push(...resourceLines(record));

  if (record.attempts > 1) {
    lines.push(`  Intentos: ${record.attempts} (los anteriores no terminaron)`);
  }
  lines.push(`  Resultado: ${outcome}`);
  if (record.error) {
    lines.push(`  Motivo: ${sanitize(record.error)}`);
  }
  return `${lines.join('\n')}\n\n`;
}

/**
 * Recorta por el principio para conservar un solo archivo.
 *
 * Corta en el `\n[` mas cercano para no dejar medio renglon huerfano arriba.
 */
function trimTextFile(target: string, incoming: string): string {
  let existing = '';
  try {
    existing = fs.readFileSync(target, 'utf8') as string;
  } catch {
    existing = '';
  }
  const body = existing.startsWith(TEXT_HEADER) ? existing.slice(TEXT_HEADER.length) : existing;
  let next = body + incoming;
  if (Buffer.byteLength(TEXT_HEADER + next, 'utf8') <= TEXT_MAX_BYTES) {
    return TEXT_HEADER + next;
  }
  const buffer = Buffer.from(next, 'utf8');
  next = buffer.subarray(Math.max(0, buffer.length - TEXT_KEEP_BYTES)).toString('utf8');
  const boundary = next.indexOf('\n[');
  if (boundary >= 0) {
    next = next.slice(boundary + 1);
  } else if (!next.startsWith('[')) {
    const first = next.indexOf('[');
    next = first >= 0 ? next.slice(first) : incoming;
  }
  return `${TEXT_HEADER}# (se recortaron las subidas mas antiguas para mantener un solo archivo)\n\n${next}`;
}

/** Escribe el bloque. Nunca lanza: el informe no puede tumbar una subida. */
function appendToFile(entry: string): string | null {
  try {
    const target = reportPath();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, trimTextFile(target, entry), { mode: 0o600 });
    return target;
  } catch {
    return null;
  }
}

/** Publica en el TXT un renglon ya terminado y lo marca como publicado. */
function publish(record: UploadReportRecord): void {
  if (!record.outcome || record.writtenAt) return;
  const written = appendToFile(formatEntry(record));
  if (!written) return;
  try {
    reportsRepo.update(record.jobId, { writtenAt: new Date().toISOString() });
  } catch {
    /* El renglon ya esta en el TXT; se reintentara en el proximo arranque. */
  }
}

/**
 * Cada marca va envuelta: un fallo del informe no puede cortar una conversion
 * ni una subida que ya estan en marcha.
 */
function guard(action: () => void): void {
  try {
    action();
  } catch {
    /* El informe es accesorio: si falla, el trabajo sigue. */
  }
}

export interface UploadReportSeed {
  label: string;
  title?: string | null;
  sourcePath?: string | null;
  videoId?: number | null;
}

/** Abre (o reabre, sumando un intento) el renglon de un trabajo. */
function openJob(jobId: string, seed: UploadReportSeed): void {
  guard(() => {
    reportsRepo.open(jobId, seed);
  });
}

function markConvertStart(jobId: string): void {
  guard(() => {
    reportsRepo.update(jobId, {
      convertStartedAt: new Date().toISOString(),
      convertEndedAt: null,
      convertReused: false
    });
  });
}

export interface ConvertOutcome {
  videoId?: number | null;
  reused?: boolean;
  backendId?: string | null;
  backendLabel?: string | null;
  usedCopy?: boolean | null;
  profile?: string | null;
  cpuBudget?: number | null;
  accelerated?: boolean | null;
}

/**
 * Sella el fin de la conversion.
 *
 * Si la conversion se reutilizo no hubo trabajo que medir: se borra la marca de
 * inicio para no inventar un tiempo que nadie gasto.
 */
function markConvertEnd(jobId: string, outcome: ConvertOutcome): void {
  guard(() => {
    const reused = outcome.reused === true;
    // Reutilizada: se borran las dos marcas para no inventar un tiempo.
    const times = reused
      ? { convertStartedAt: null, convertEndedAt: null }
      : { convertEndedAt: new Date().toISOString() };
    reportsRepo.update(jobId, {
      ...times,
      convertReused: reused,
      videoId: outcome.videoId ?? null,
      backendId: outcome.backendId ?? null,
      backendLabel: outcome.backendLabel ?? null,
      usedCopy: outcome.usedCopy ?? null,
      profile: outcome.profile ?? null,
      cpuBudget: outcome.cpuBudget ?? null,
      accelerated: outcome.accelerated ?? null
    });
  });
}

/** El video ya estaba convertido: no hubo conversion en este trabajo. */
function markConvertSkipped(jobId: string, videoId: number | null): void {
  guard(() => {
    reportsRepo.update(jobId, { convertReused: true, videoId });
  });
}

function markUploadStart(jobId: string): void {
  guard(() => {
    reportsRepo.update(jobId, { uploadStartedAt: new Date().toISOString(), uploadEndedAt: null });
  });
}

export interface UploadOutcome {
  totalFiles?: number | null;
  totalBytes?: number | null;
}

/** Cierra el renglon como completado y lo publica en el TXT. */
function markDone(jobId: string, outcome: UploadOutcome = {}): void {
  guard(() => {
    const record = reportsRepo.update(jobId, {
      uploadEndedAt: new Date().toISOString(),
      outcome: 'done',
      error: null,
      totalFiles: outcome.totalFiles ?? null,
      totalBytes: outcome.totalBytes ?? null
    }) as UploadReportRecord | null;
    if (record) publish(record);
  });
}

/**
 * Cierra el renglon como fallido y lo publica.
 *
 * Una conversion que fallo antes de subir queda igualmente en el informe, con
 * la subida marcada como no iniciada: el usuario pidio ver tambien eso.
 */
function markError(jobId: string, error: string): void {
  guard(() => {
    const record = reportsRepo.update(jobId, {
      outcome: 'error',
      error: sanitize(error, 'Fallo sin mensaje.')
    }) as UploadReportRecord | null;
    if (record) publish(record);
  });
}

function markCancelled(jobId: string): void {
  guard(() => {
    const record = reportsRepo.update(jobId, {
      outcome: 'cancelled',
      error: null
    }) as UploadReportRecord | null;
    if (record) publish(record);
  });
}

/**
 * Al arrancar: cierra lo que quedo a medias y vuelca lo que no llego al TXT.
 *
 * Cubre el cierre brusco. Un trabajo cortado a mitad de subida aparece como
 * interrumpido en vez de desaparecer sin rastro.
 */
function flushPending(): number {
  let published = 0;
  guard(() => {
    reportsRepo.closeInterrupted();
    for (const record of reportsRepo.listUnwritten() as UploadReportRecord[]) {
      publish(record);
      published += 1;
    }
    reportsRepo.pruneWritten(KEEP_DAYS);
  });
  return published;
}

/** Abre el archivo en el explorador, creandolo si todavia no existe. */
async function openReportFile(): Promise<string> {
  const target = reportPath();
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (!fs.existsSync(target)) {
      fs.writeFileSync(target, TEXT_HEADER, { mode: 0o600 });
    }
  } catch {
    /* Si no se puede crear, se intenta revelar lo que haya. */
  }
  await shell.showItemInFolder(target);
  return target;
}

module.exports = {
  openJob,
  markConvertStart,
  markConvertEnd,
  markConvertSkipped,
  markUploadStart,
  markDone,
  markError,
  markCancelled,
  flushPending,
  openReportFile,
  reportPath,
  formatEntry,
  REPORT_DIR,
  REPORT_FILE,
  TEXT_MAX_BYTES
};
