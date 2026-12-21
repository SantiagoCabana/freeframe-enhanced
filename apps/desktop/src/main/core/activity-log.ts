'use strict';

const { app, shell } = require('electron');
const fs = require('fs');
const path = require('path');

const ACTIVITY_FILE = 'activity.log';
const ERROR_FILE = 'errors.jsonl';
const MAX_BYTES = 1024 * 1024;
const KEEP_BYTES = 640 * 1024;
const MAX_ENTRIES = 500;
const DEDUP_MS = 30000;
const LEVELS = new Set(['info', 'success', 'warning', 'error', 'critical']);

/**
 * Reporte legible de errores, en Documentos.
 *
 * El registro que consume la app sigue siendo `errors.jsonl` (estructurado, en
 * userData). Este archivo es una COPIA humana pensada para que el usuario la
 * abra o la mande por correo sin tener que leer JSON.
 *
 * Regla dura: SIEMPRE un solo archivo. Nada de `errores.1.txt`, `.bak` ni
 * temporales al lado; cuando llega al tope se reescribe en el sitio dejando
 * solo la cola reciente. Un usuario que entra a su carpeta de Documentos debe
 * encontrar exactamente un `errores.txt` y nunca una pila de rotados.
 */
const ERROR_TEXT_DIR = 'FreeFrame-desktop';
const ERROR_TEXT_FILE = 'errores.txt';
const TEXT_MAX_BYTES = 512 * 1024;
const TEXT_KEEP_BYTES = 320 * 1024;
const TEXT_MAX_ENTRY_CHARS = 4000;
const TEXT_LEVELS = new Set(['error', 'critical']);
const TEXT_LEVEL_LABEL = { error: 'ERROR', critical: 'CRÍTICO' };

type ActivityLevel = 'info' | 'success' | 'warning' | 'error' | 'critical';
type SanitizedValue = string | number | boolean | null | SanitizedValue[] | { [key: string]: SanitizedValue };

interface ActivityEntry {
  id: string;
  timestamp: string;
  level: ActivityLevel;
  source: string;
  message: string;
  detail: string | null;
  context: SanitizedValue;
}

const TEXT_HEADER = [
  '# Errores de FreeFrame-desktop',
  '# Archivo unico: al llegar al tope se recorta lo mas antiguo y se conserva',
  '# este mismo archivo. No se generan copias ni versiones anteriores.',
  '# Las claves, tokens y firmas de las URLs aparecen como [OCULTO] a proposito.',
  ''
].join('\n');

/**
 * Mensajes que nunca se deduplican.
 *
 * Un fallo nativo del renderer siempre escribe el mismo texto, asi que el
 * deduplicador descartaba los que ocurrian seguidos y el reporte perdia
 * justamente los casos que hay que investigar. Aqui cada uno cuenta.
 */
const NEVER_DEDUP = new Set([
  'La interfaz se reinició después de un fallo.',
  'La interfaz dejó de responder temporalmente.'
]);

let sequence = 0;
let notify: (entry: ActivityEntry) => void = () => {};
const recent = new Map<string, number>();
const suppressed = new Map<string, number>();

function filePath(name: string): string {
  return path.join(app.getPath('userData'), name);
}

/** Ruta del unico reporte legible de errores. */
function errorTextPath() {
  return path.join(app.getPath('documents'), ERROR_TEXT_DIR, ERROR_TEXT_FILE);
}

function sanitize(value: unknown, fallback = ''): string {
  let text = String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
  text = text
    .replace(/([?&](?:key|token|signature|x-amz-signature|access_token)=)[^&\s]+/gi, '$1[OCULTO]')
    .replace(/(bearer\s+)[a-z0-9._~-]+/gi, '$1[OCULTO]')
    .replace(/(https?:\/\/[^\s?#]+)\?[^\s]+/gi, '$1?[PARAMETROS OCULTOS]');
  return text || fallback;
}

function sanitizeContext(value: unknown, depth = 0): SanitizedValue {
  if (depth > 3 || value == null) return null;
  if (typeof value === 'string') return sanitize(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => sanitizeContext(item, depth + 1));
  if (typeof value !== 'object') return sanitize(value);
  return Object.fromEntries(Object.entries(value).slice(0, 30).map(([key, item]) => [sanitize(key, 'dato'), sanitizeContext(item, depth + 1)]));
}

function rotateIfNeeded(target: string): void {
  try {
    if (!fs.existsSync(target) || fs.statSync(target).size <= MAX_BYTES) return;
    const data = fs.readFileSync(target);
    let start = Math.max(0, data.length - KEEP_BYTES);
    while (start < data.length && data[start] !== 0x0a) start += 1;
    fs.writeFileSync(target, data.subarray(Math.min(start + 1, data.length)), { mode: 0o600 });
  } catch {
    // Registrar actividad nunca debe interrumpir el trabajo principal.
  }
}

function append(target: string, entry: ActivityEntry): void {
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    rotateIfNeeded(target);
    fs.appendFileSync(target, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch {
    // El visor en memoria sigue funcionando aunque falle el disco.
  }
}

// --- Reporte legible (un unico errores.txt) ---------------------------------

function formatLocalTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso || '');
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * Aplana el contexto ya saneado a `clave: valor` de una sola linea.
 * El objetivo es que se lea, no que se pueda volver a parsear: para eso ya
 * esta el JSONL.
 */
function flattenContext(value: SanitizedValue, prefix = '', out: string[] = []): string[] {
  if (value == null || out.length >= 20) return out;
  if (typeof value !== 'object') {
    out.push(`${prefix || 'dato'}: ${String(value)}`);
    return out;
  }
  for (const [key, item] of Object.entries(value)) {
    const label = prefix ? `${prefix}.${key}` : key;
    if (item != null && typeof item === 'object') flattenContext(item, label, out);
    else if (item != null) out.push(`${label}: ${String(item)}`);
    if (out.length >= 20) break;
  }
  return out;
}

/**
 * Bloque de texto de una entrada. Empieza SIEMPRE con `[` en la primera
 * columna: ese es el marcador que usa el recorte para no cortar una entrada
 * por la mitad.
 */
function formatTextEntry(entry: ActivityEntry): string {
  const level = TEXT_LEVEL_LABEL[entry.level as keyof typeof TEXT_LEVEL_LABEL] || entry.level.toUpperCase();
  const head = [`[${formatLocalTime(entry.timestamp)}] ${level} · ${entry.source}`, `  ${entry.message}`];
  const context = flattenContext(entry.context);
  for (const line of context) head.push(`  ${line}`);

  // El detalle va al final y se recorta por el PRINCIPIO: en el volcado de un
  // programa que falla, la causa esta en las ultimas lineas. Recortando por
  // delante (como antes) el reporte guardaba el arranque del log y perdia
  // justo el mensaje de error.
  const fixed = `${head.join('\n')}\n`;
  if (!entry.detail) return `${fixed}\n`;

  // Se descuentan unos caracteres extra por la sangria y el marcador de corte.
  const budget = TEXT_MAX_ENTRY_CHARS - fixed.length - 16;
  if (budget <= 0) return `${fixed}\n`;

  const complete = entry.detail.length <= budget;
  const body = complete ? entry.detail : tailLines(entry.detail, budget);
  const marker = complete ? '' : '  […]\n';
  return `${fixed}${marker}${indentDetail(body)}\n\n`;
}

/**
 * Cola del texto que cabe en `budget`, cortando en un salto de linea.
 *
 * Cortar en cualquier posicion podia dejar una linea arrancando con `[`
 * (el log de FFmpeg esta lleno de `[hls @ ...]`), y eso hace que
 * `trimTextFile` lo confunda con el inicio de otra entrada.
 */
function tailLines(text: string, budget: number): string {
  const tail = text.slice(-budget);
  const boundary = tail.indexOf('\n');
  const clean = boundary === -1 ? tail : tail.slice(boundary + 1);
  return clean.replace(/^\s+/, '');
}

/**
 * Sangra el detalle para que ninguna de sus lineas empiece con `[` en la
 * primera columna: ese caracter es el marcador que usa `trimTextFile` para
 * reconocer donde arranca una entrada.
 */
function indentDetail(detail: string): string {
  return detail
    .split('\n')
    .map((line, index) => (index === 0 ? `  Detalle: ${line}` : `  ${line}`))
    .join('\n');
}

/**
 * Deja el archivo dentro del tope conservando la cola reciente.
 *
 * Se reescribe EL MISMO archivo (truncate + write). No se usa un temporal con
 * rename ni se renombra el viejo: cualquiera de las dos cosas deja, aunque sea
 * un instante, un segundo TXT en la carpeta del usuario, que es justo lo que
 * este archivo promete no hacer.
 */
function trimTextFile(target: string, incoming: string): string {
  let existing = '';
  try {
    existing = fs.readFileSync(target, 'utf8');
  } catch {
    existing = '';
  }

  const body = existing.startsWith(TEXT_HEADER) ? existing.slice(TEXT_HEADER.length) : existing;
  let next = body + incoming;

  if (Buffer.byteLength(TEXT_HEADER + next, 'utf8') <= TEXT_MAX_BYTES) return TEXT_HEADER + next;

  // Cortar por el final: se conservan los errores mas recientes, que son los
  // que sirven para diagnosticar.
  const buffer = Buffer.from(next, 'utf8');
  next = buffer.subarray(Math.max(0, buffer.length - TEXT_KEEP_BYTES)).toString('utf8');

  // Descartar el resto de la entrada que quedo partida arriba.
  const boundary = next.indexOf('\n[');
  next = boundary === -1 ? next : next.slice(boundary + 1);
  if (!next.startsWith('[')) {
    const first = next.indexOf('[');
    next = first === -1 ? incoming : next.slice(first);
  }

  return `${TEXT_HEADER}# (se recortaron los errores mas antiguos para mantener un solo archivo)\n\n${next}`;
}

/**
 * Refleja un error en el unico `errores.txt`. Nunca lanza: registrar no puede
 * tumbar la conversion ni la subida en curso.
 */
function mirrorToTextFile(entry: ActivityEntry): string | null {
  if (!TEXT_LEVELS.has(entry.level)) return null;
  const target = errorTextPath();
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const contents = trimTextFile(target, formatTextEntry(entry));
    fs.writeFileSync(target, contents, { mode: 0o600 });
    return target;
  } catch {
    return null;
  }
}

function write(level: unknown, source: unknown, message: unknown, detail: unknown = null, context: unknown = null): ActivityEntry | null {
  const candidateLevel = String(level).toLowerCase();
  const safeLevel: ActivityLevel = LEVELS.has(candidateLevel) ? candidateLevel as ActivityLevel : 'info';
  const safeSource = sanitize(source, 'Aplicación');
  const safeMessage = sanitize(message, 'Evento');
  const safeDetail = detail == null ? null : sanitize(detail) || null;
  const key = `${safeLevel}|${safeSource}|${safeMessage}|${safeDetail || ''}`;
  const now = Date.now();
  // Los fallos nativos escriben siempre el mismo texto, asi que el deduplicador
  // los tragaba y el reporte quedaba con huecos: justo lo que hace falta para
  // investigarlos. Esos quedan exentos y cada uno se registra.
  const deduplicable = !NEVER_DEDUP.has(safeMessage);
  const previous = deduplicable ? recent.get(key) : undefined;
  if (previous && now - previous < DEDUP_MS) {
    suppressed.set(key, (suppressed.get(key) || 0) + 1);
    return null;
  }
  const skipped = suppressed.get(key) || 0;
  suppressed.delete(key);
  recent.set(key, now);
  if (recent.size > 100) {
    for (const [candidate, time] of recent) {
      if (now - time > DEDUP_MS) {
        recent.delete(candidate);
        suppressed.delete(candidate);
      }
    }
  }

  // Cuando se callaron repeticiones, se dice cuantas: un hueco silencioso en el
  // reporte hace pensar que el fallo ocurrio una sola vez.
  const detailWithSkipped = skipped > 0
    ? `${safeDetail ? `${safeDetail} · ` : ''}se omitieron ${skipped} repeticion(es) en los últimos ${Math.round(DEDUP_MS / 1000)} s`
    : safeDetail;

  const entry = {
    id: `${now}-${sequence++}`,
    timestamp: new Date(now).toISOString(),
    level: safeLevel,
    source: safeSource,
    message: safeMessage,
    detail: detailWithSkipped,
    context: context && typeof context === 'object' ? sanitizeContext(context) : null
  };

  append(filePath(ACTIVITY_FILE), entry);
  if (TEXT_LEVELS.has(safeLevel)) {
    append(filePath(ERROR_FILE), entry);
    mirrorToTextFile(entry);
  }
  notify(entry);
  return entry;
}

function readEntries(name: string, limit = 200): ActivityEntry[] {
  const safeLimit = Math.max(1, Math.min(MAX_ENTRIES, Number(limit) || 200));
  try {
    return fs.readFileSync(filePath(name), 'utf8').split('\n').filter(Boolean).slice(-safeLimit).reverse().flatMap((line: string) => {
      try { return [JSON.parse(line) as ActivityEntry]; } catch { return []; }
    });
  } catch {
    return [];
  }
}

function clear() {
  for (const name of [ACTIVITY_FILE, ERROR_FILE]) {
    try { fs.rmSync(filePath(name), { force: true }); } catch { /* no-op */ }
  }
  // El reporte legible se vacia, no se borra: si el usuario lo tenia abierto o
  // anclado, la ruta sigue siendo valida.
  try {
    const target = errorTextPath();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, TEXT_HEADER, { mode: 0o600 });
  } catch { /* no-op */ }
  recent.clear();
  suppressed.clear();
  return true;
}

/**
 * Muestra el reporte legible en el explorador de archivos.
 * Se apunta al TXT y no al JSONL: el boton existe para que una persona lea lo
 * que paso, y ese es el archivo pensado para eso.
 */
async function openErrorFile() {
  const target = errorTextPath();
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (!fs.existsSync(target)) fs.writeFileSync(target, TEXT_HEADER, { mode: 0o600 });
  } catch { /* se intenta revelar igual: puede existir de una sesion previa */ }
  await shell.showItemInFolder(target);
  return target;
}

function setNotifier(callback: unknown): void {
  notify = typeof callback === 'function' ? callback as (entry: ActivityEntry) => void : () => {};
}

module.exports = {
  info: (source: unknown, message: unknown, detail?: unknown, context?: unknown) => write('info', source, message, detail, context),
  success: (source: unknown, message: unknown, detail?: unknown, context?: unknown) => write('success', source, message, detail, context),
  warning: (source: unknown, message: unknown, detail?: unknown, context?: unknown) => write('warning', source, message, detail, context),
  error: (source: unknown, message: unknown, detail?: unknown, context?: unknown) => write('error', source, message, detail, context),
  critical: (source: unknown, message: unknown, detail?: unknown, context?: unknown) => write('critical', source, message, detail, context),
  write,
  list: (limit?: number) => readEntries(ACTIVITY_FILE, limit),
  listErrors: (limit?: number) => readEntries(ERROR_FILE, limit),
  clear,
  openErrorFile,
  errorTextPath,
  setNotifier,
  TEXT_MAX_BYTES,
  ERROR_TEXT_DIR,
  ERROR_TEXT_FILE,
  NEVER_DEDUP
};
