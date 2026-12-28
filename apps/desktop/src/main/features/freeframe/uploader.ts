'use strict';

/**
 * Subida de una carpeta HLS completa a FreeFrame.
 *
 * Un video de una hora en cuatro calidades pasa los dos mil archivos, asi que
 * el diseno gira alrededor de eso:
 *
 * - Las URLs se firman por lotes (una peticion cada 500 archivos) en vez de
 *   una por archivo.
 * - Los PUT van con concurrencia limitada: demasiados en paralelo saturan la
 *   conexion domestica y empiezan a fallar por timeout.
 * - Cada archivo reintenta con espera creciente, porque en una tanda tan
 *   larga un error de red aislado es esperable, no excepcional.
 * - `master.m3u8` se sube ULTIMO a proposito: el servidor lo usa como senal
 *   de que el resto ya esta arriba, y ademas evita que un reproductor lea un
 *   manifiesto cuyos segmentos todavia no existen.
 */

const fs = require('fs');
const path = require('path');

const api = require('./api');
const { createSlots } = require('../../core/slots');

interface UploadFile {
  path: string;
  fullPath: string;
  sizeBytes: number;
}

interface UploadTarget {
  path: string;
  url: string;
  contentType: string;
  cacheControl: string | null;
}

interface UploadControl {
  cancelled: boolean;
  paused?: boolean;
  signal?: AbortSignal;
  abort?: () => void;
}

interface RenditionMetadata {
  name: string;
  width: number;
  height: number;
}

interface UploadMetadata {
  title: string;
  originalFilename?: string | null;
  durationSec?: number | null;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  renditions?: RenditionMetadata[];
}

interface UploadProgress {
  phase: 'preparing' | 'uploading' | 'finishing' | 'done';
  totalFiles: number;
  totalBytes: number;
  uploadedFiles: number;
  uploadedBytes: number;
  percent?: number;
}

interface UploadParams {
  outputDir: string;
  metadata: UploadMetadata;
  projectId: string;
  folderId?: string | null;
  assetId?: string | null;
  /**
   * Version abierta de un intento anterior. Si sigue viva, la subida continua
   * sobre ella y salta los archivos que el bucket ya tiene; si el servidor la
   * rechaza, se abre una version nueva sin fallar.
   */
  resumeVersionId?: string | null;
  onProgress?: (progress: UploadProgress) => void;
  control?: UploadControl;
  /**
   * Avisa del asset reservado en cuanto existe, antes de subir un solo byte.
   * Quien encola lo guarda para que un reintento reuse ese asset en vez de
   * crear otro: sin esto, pausar y reanudar publicaba el video dos veces.
   */
  onReserved?: (assetId: string) => void;
  /**
   * Avisa de la version abierta en cuanto existe. Quien encola la guarda para
   * que un reintento la retome: sin esto, cada intento abriria una version
   * nueva y los segmentos del intento anterior quedarian inalcanzables.
   */
  onVersionOpen?: (versionId: string) => void;
  /**
   * Avisa cuando se pierde la conexion y cuando vuelve. La subida no falla por
   * un corte de red: espera y continua donde iba.
   */
  onConnection?: (state: 'offline' | 'online', detail?: string) => void;
  /**
   * Descarta en el servidor la version de una subida cancelada. Quien sube
   * pasa una que recuerda el pendiente si no hay red; por defecto se llama a
   * la API una vez.
   */
  discard?: (versionId: string) => Promise<unknown>;
  /** Esperas entre reintentos sin conexion; los tests las acortan. */
  reconnectDelays?: number[];
}

interface UploadResult {
  assetId: string;
  versionId: string;
  status: string;
  isPrivate: boolean | null;
  s3Prefix: string;
  totalFiles: number;
  totalBytes: number;
}

/**
 * Lo que la subida necesita saber de la version destino, venga de abrir una
 * nueva o de retomar la de un intento anterior.
 */
interface IngestHandle {
  assetId: string;
  versionId: string;
  s3Prefix: string;
}

// Ajustado a una conexion domestica: mas hilos no suben el caudal total y si
// aumentan los timeouts.
const CONCURRENCY = 6;

/**
 * Tope de PUT simultaneos entre TODAS las subidas. Con varios videos subiendo
 * a la vez cada uno conserva sus trabajadores, pero la conexion se reparte:
 * sin este cupo comun, tres subidas abririan dieciocho conexiones y todas
 * irian mas lentas que de a una.
 */
const GLOBAL_PUT_LIMIT = 6;
const putSlots = createSlots(GLOBAL_PUT_LIMIT);

// El endpoint acepta hasta 500 por lote.
const PRESIGN_BATCH_SIZE = 400;

/**
 * Reintentos por archivo.
 *
 * Eran 3 con espera lineal de 800 ms: toda la insistencia duraba 2,4 segundos.
 * R2 devuelve 500 `InternalError` de vez en cuando y ese hipo dura mas que eso,
 * asi que una subida de miles de segmentos se caia entera por uno solo. Con
 * retroceso exponencial estos 6 intentos insisten durante unos 25 segundos.
 */
const MAX_ATTEMPTS = 6;
const RETRY_BASE_MS = 800;
const RETRY_MAX_MS = 10_000;

/**
 * Respuestas que merecen otro intento.
 *
 * 408/429 y la familia 5xx son transitorias: el objeto no esta, pero lo estara
 * si se vuelve a pedir. En cambio 403 (firma vencida o mal formada) y 404
 * (ruta inexistente) no cambian por insistir, y reintentarlas solo alarga el
 * fallo. 401 tampoco: la credencial no se arregla sola.
 */
const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504, 507, 509]);

/**
 * Esperas entre intentos cuando se cae la conexion: crecen hasta 30 segundos
 * y desde ahi se repiten sin limite. Un corte de red no es motivo para perder
 * una subida de horas: cuando vuelve la conexion, la subida sigue sola.
 */
const RECONNECT_DELAYS_MS = [2000, 5000, 10000, 20000, 30000];

/**
 * Tope de un PUT. Un segmento pesa cerca de un megabyte: si en dos minutos no
 * llego, la conexion esta muerta, y sin este tope la peticion quedaba colgada
 * varios minutos antes de enterarse.
 */
const PUT_TIMEOUT_MS = 120_000;

// Un segmento pesa cerca de un megabyte; este techo deja margen de sobra y
// corta cualquier archivo anomalo antes de intentar subirlo.
const MAX_FILE_BYTES = 512 * 1024 * 1024;

const UPLOADABLE_EXT = new Set(['.m3u8', '.ts', '.jpg']);
const MASTER_NAME = 'master.m3u8';

/** Lista recursiva de archivos subibles, con ruta relativa en formato POSIX. */
function collectFiles(rootDir: string): UploadFile[] {
  const out: UploadFile[] = [];

  const walk = (dir: string, prefix: string): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        walk(full, relative);
        continue;
      }
      if (!entry.isFile()) continue;

      const ext = path.extname(entry.name).toLowerCase();
      if (!UPLOADABLE_EXT.has(ext)) continue;

      const size = fs.statSync(full).size;
      if (size > MAX_FILE_BYTES) {
        throw new Error(`El archivo ${relative} supera el tamano permitido.`);
      }

      out.push({ path: relative, fullPath: full, sizeBytes: size });
    }
  };

  walk(rootDir, '');
  return out;
}

/**
 * Ordena dejando el master al final.
 * El resto va como venga: el orden entre segmentos no importa.
 */
function orderForUpload(files: UploadFile[]): UploadFile[] {
  const rest: UploadFile[] = [];
  const master: UploadFile[] = [];
  for (const file of files) {
    if (file.path === MASTER_NAME) master.push(file);
    else rest.push(file);
  }
  return [...rest, ...master];
}

/**
 * Punto de control antes de cada PUT.
 *
 * Pausar ya NO espera dentro de la subida: corta el intento y devuelve el
 * control a la cola, que sigue con el siguiente trabajo. La espera activa que
 * habia aqui dejaba el bucle de la cola detenido en el `await` de la subida,
 * asi que pausar un video congelaba toda la cola hasta que alguien cancelaba
 * esa subida desde otra pantalla.
 */
function checkpoint(control: UploadControl): void {
  if (control.cancelled) throw new Error('cancelled');
  if (control.paused) throw new Error('paused');
}

/** Fallo de un PUT que conserva el codigo para decidir si vale reintentar. */
class UploadHttpError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'UploadHttpError';
    this.status = status;
  }
}

/**
 * El fallo vino de no tener respuesta: red caida, DNS, o una peticion que no
 * termino a tiempo. Solo se reconoce lo que es claramente de red; un archivo
 * que no se puede leer o un error de programa no deben esperar para siempre.
 */
function isConnectionLoss(error: unknown): boolean {
  if (error instanceof UploadHttpError) return false;
  if (error && typeof error === 'object' && 'offline' in error) {
    return Boolean((error as { offline?: boolean }).offline);
  }
  if (error instanceof TypeError) return true; // `fetch failed` de undici
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

/** El servidor respondio, pero con un fallo pasajero que vale reintentar. */
function isTransient(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('status' in error)) return false;
  return RETRYABLE_STATUS.has(Number((error as { status: unknown }).status));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Espera que se corta en cuanto el usuario cancela o pausa: con la red caida
 * la espera puede durar 30 segundos y nadie deberia esperar eso para detener
 * una subida.
 */
function rest(ms: number, control: UploadControl): Promise<void> {
  return new Promise((resolve) => {
    const signal = control.signal;
    let watch: ReturnType<typeof setInterval> | null = null;
    const done = (): void => {
      clearTimeout(timer);
      if (watch) clearInterval(watch);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    watch = setInterval(() => {
      if (control.cancelled || control.paused) done();
    }, 250);
    signal?.addEventListener('abort', done, { once: true });
    if (signal?.aborted) done();
  });
}

/**
 * Estado de la conexion compartido por todos los trabajadores de una subida.
 * Seis PUT en paralelo descubren el mismo corte a la vez; el aviso "se perdio
 * la conexion" tiene que salir una sola vez, y "volvio" tambien.
 */
interface ConnectionWatch {
  lost: (detail: string) => void;
  ok: () => void;
}

function createConnectionWatch(onConnection: UploadParams['onConnection']): ConnectionWatch {
  let offline = false;
  return {
    lost(detail) {
      if (offline) return;
      offline = true;
      onConnection?.('offline', detail);
    },
    ok() {
      if (!offline) return;
      offline = false;
      onConnection?.('online');
    }
  };
}

interface RetryContext {
  control: UploadControl;
  watch: ConnectionWatch;
  delays: number[];
}

/**
 * Ejecuta un paso de la subida insistiendo lo necesario.
 *
 * - Sin conexion: espera y vuelve a intentar SIN limite. La subida queda en
 *   "reconectando" y sigue sola cuando vuelve la red; perder horas de subida
 *   por un corte de wifi no tiene sentido.
 * - Fallo pasajero del servidor (5xx, 429): unos pocos intentos con espera
 *   creciente, porque si persiste hay un problema real que mostrar.
 * - Cualquier otro error (403, 404, 409, archivo ilegible) sale de inmediato.
 *
 * Cancelar o pausar cortan en el acto, incluso a mitad de una espera.
 */
async function withReconnect<T>(task: () => Promise<T>, ctx: RetryContext): Promise<T> {
  let outages = 0;
  let transient = 0;

  for (let attempt = 0; ; attempt += 1) {
    // El primer intento lo decide quien llama (reservar el asset debe ocurrir
    // aunque la subida ya este pausada); tras una espera se respeta la pausa.
    if (attempt > 0) checkpoint(ctx.control);
    try {
      const value = await task();
      ctx.watch.ok();
      return value;
    } catch (error) {
      if (ctx.control.cancelled) throw new Error('cancelled');
      if (ctx.control.paused) throw new Error('paused');

      if (isConnectionLoss(error)) {
        ctx.watch.lost(errorText(error));
        transient = 0;
        const delay = ctx.delays[Math.min(outages, ctx.delays.length - 1)] ?? 30_000;
        outages += 1;
        await rest(delay, ctx.control);
        continue;
      }

      // Un 403 o un 404 no se arreglan insistiendo: cortar ya deja el error
      // real a la vista en vez de enterrarlo bajo medio minuto de esperas.
      if (!isTransient(error) || transient >= MAX_ATTEMPTS - 1) throw error;
      transient += 1;
      await rest(backoffDelay(transient), ctx.control);
    }
  }
}

/** Espera con retroceso exponencial y jitter, acotada por `RETRY_MAX_MS`. */
function backoffDelay(attempt: number): number {
  const base = Math.min(RETRY_BASE_MS * (2 ** (attempt - 1)), RETRY_MAX_MS);
  // El jitter evita que los 6 trabajadores reintenten en el mismo instante y
  // vuelvan a golpear al servidor en bloque.
  return base + Math.floor(Math.random() * 400);
}

/**
 * Sube un archivo a su URL firmada.
 *
 * El `Content-Type` tiene que ser identico al que se uso al firmar: forma
 * parte de la firma y R2 rechaza la peticion si difiere.
 */
async function putFile(target: UploadTarget, file: UploadFile, signal?: AbortSignal): Promise<void> {
  const body = fs.readFileSync(file.fullPath);

  const headers: Record<string, string> = {
    'Content-Type': target.contentType,
    'Content-Length': String(body.length)
  };

  // El bucket guarda las cabeceras que llegan en el PUT, no las que el
  // servidor puso al firmar. Sin esto los segmentos quedarian sin cache y el
  // reproductor los bajaria de nuevo en cada reproduccion.
  if (target.cacheControl) headers['Cache-Control'] = target.cacheControl;

  // Con la red caida a mitad de un PUT, la peticion puede quedar colgada
  // minutos: el tope propio la corta para reintentar cuanto antes.
  const timeout = AbortSignal.timeout(PUT_TIMEOUT_MS);
  const response = await fetch(target.url, {
    method: 'PUT',
    headers,
    body,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new UploadHttpError(
      `PUT ${file.path} respondio ${response.status}. ${text.slice(0, 200)}`,
      response.status
    );
  }
}

/**
 * Las URLs firmadas vencen a las 6 horas. Despues de un corte largo, un 403
 * casi seguro es una firma vencida y no un permiso negado: se firma ese
 * archivo de nuevo una vez antes de dar el error por real.
 */
const RESIGN_AFTER_MS = 30 * 60 * 1000;

/**
 * Sube un archivo con reintentos. Una cancelacion o una pausa cortan de
 * inmediato: reintentar algo que el usuario acaba de detener solo retrasa el
 * momento en que la cola recupera el control.
 */
async function putWithRetry(
  target: UploadTarget,
  file: UploadFile,
  ctx: RetryContext,
  resign?: () => Promise<UploadTarget | null>,
  signedAt = Date.now()
): Promise<void> {
  checkpoint(ctx.control);
  // El cupo se pide en cada intento y se suelta al terminarlo: una subida que
  // espera a que vuelva la red no retiene conexiones que otra podria usar.
  const send = (to: UploadTarget) => putSlots.run(() => putFile(to, file, ctx.control.signal), ctx.control.signal);
  try {
    await withReconnect(() => send(target), ctx);
  } catch (error) {
    const expired = error instanceof UploadHttpError && error.status === 403
      && resign && Date.now() - signedAt > RESIGN_AFTER_MS;
    if (!expired) throw error;
    const fresh = await resign();
    if (!fresh) throw error;
    await withReconnect(() => send(fresh), ctx);
  }
}

/**
 * Corre tareas con un tope de concurrencia.
 * Es un pool simple: N trabajadores tomando de un indice compartido.
 */
async function runPool<T>(items: T[], worker: (item: T) => Promise<void>, limit: number): Promise<void> {
  let index = 0;
  let failure: unknown = null;

  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      if (failure) return;
      const current = index;
      index += 1;
      if (current >= items.length) return;

      try {
        await worker(items[current]!);
      } catch (error) {
        // El primer error detiene al resto: seguir subiendo archivos de un
        // asset que ya fallo es tiempo y ancho de banda tirados.
        failure = error;
        return;
      }
    }
  });

  await Promise.all(runners);
  if (failure) throw failure instanceof Error ? failure : new Error(String(failure));
}

/**
 * Prepara la continuacion de una version abierta.
 *
 * Devuelve `null` ante cualquier problema, y eso es deliberado: reanudar es una
 * optimizacion, no un requisito. Si el servidor ya cerro la version, pertenece a
 * otra sesion o no conoce la ruta (instalacion vieja), se empieza una version
 * nueva y se reenvia todo. Lo contrario seria dejar al usuario sin poder
 * reintentar por un detalle del estado remoto.
 *
 * Solo se dan por subidos los archivos cuyo tamano coincide exactamente con el
 * local. Un PUT cortado puede dejar un objeto incompleto, y confiar en el nombre
 * publicaria un video con un segmento truncado: el reproductor fallaria recien
 * en manos del espectador, que es el peor momento posible para enterarse.
 *
 * El master nunca se salta aunque este arriba: es la senal de que el resto ya
 * llego y debe ser el ultimo PUT de todos modos.
 */
async function loadResumable(
  versionId: string,
  files: UploadFile[],
  ctx: RetryContext
): Promise<{ ingest: IngestHandle; alreadyUploaded: Set<string> } | null> {
  let remote: { versionId: string; assetId: string; s3Prefix: string; files: Array<{ path: string; sizeBytes: number }> };
  try {
    // Sin red no se sabe si la version sigue viva: se espera a saberlo en vez
    // de abrir otra y dejar huerfanos los segmentos que ya subieron.
    remote = await withReconnect(() => api.listUploadedFiles(versionId), ctx);
  } catch (error) {
    if (ctx.control.cancelled || ctx.control.paused) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    console.error('[freeframe] no se pudo reanudar la version:', detail);
    return null;
  }

  const sizeByPath = new Map(remote.files.map((file) => [file.path, file.sizeBytes]));
  const alreadyUploaded = new Set<string>();
  for (const file of files) {
    if (file.path === MASTER_NAME) continue;
    if (sizeByPath.get(file.path) === file.sizeBytes) alreadyUploaded.add(file.path);
  }

  return {
    ingest: {
      assetId: remote.assetId,
      versionId: remote.versionId,
      s3Prefix: remote.s3Prefix
    },
    alreadyUploaded
  };
}

/**
 * Sube una carpeta HLS completa.
 *
 * @param {object} params
 * @param {string} params.outputDir carpeta con master.m3u8 y las renditions
 * @param {object} params.metadata datos del video para crear el asset
 * @param {string} params.projectId proyecto destino
 * @param {string|null} params.folderId carpeta destino, opcional
 * @param {(p: object) => void} params.onProgress
 * @param {object} params.control `{cancelled, signal}` para abortar
 * @param {(assetId: string) => void} params.onReserved asset ya reservado
 */
async function uploadHlsFolder({
  outputDir,
  metadata,
  projectId,
  folderId = null,
  assetId = null,
  resumeVersionId = null,
  onProgress = () => {},
  control = { cancelled: false },
  onReserved = () => {},
  onVersionOpen = () => {},
  onConnection,
  discard,
  reconnectDelays = RECONNECT_DELAYS_MS
}: UploadParams): Promise<UploadResult> {
  const ctx: RetryContext = { control, watch: createConnectionWatch(onConnection), delays: reconnectDelays };

  if (!fs.existsSync(path.join(outputDir, MASTER_NAME))) {
    throw new Error('La carpeta no tiene master.m3u8. Vuelve a convertir el video.');
  }

  const files = orderForUpload(collectFiles(outputDir));
  if (files.length === 0) {
    throw new Error('La carpeta de salida esta vacia.');
  }

  const totalBytes = files.reduce((sum, f) => sum + f.sizeBytes, 0);

  onProgress({ phase: 'preparing', totalFiles: files.length, totalBytes, uploadedFiles: 0, uploadedBytes: 0 });

  // Reanudar es siempre un intento: si el servidor no reconoce la version, ya
  // la cerro, o pertenece a otra sesion, se empieza una version nueva en vez de
  // fallar. Un reintento que no puede continuar debe poder empezar de cero.
  const resumed = resumeVersionId ? await loadResumable(resumeVersionId, files, ctx) : null;

  const ingestPayload = {
    project_id: projectId,
    folder_id: folderId,
    asset_name: metadata.title,
    original_filename: metadata.originalFilename || `${metadata.title}.mp4`,
    duration_seconds: metadata.durationSec ?? null,
    width: metadata.width ?? null,
    height: metadata.height ?? null,
    fps: metadata.fps ?? null,
    total_bytes: totalBytes,
    file_count: files.length,
    renditions: (metadata.renditions || []).map((r) => ({
      name: r.name,
      width: r.width,
      height: r.height,
      playlist_path: `${r.name}/playlist.m3u8`
    }))
  };
  const ingest: IngestHandle = resumed
    ? resumed.ingest
    : await withReconnect(() => (assetId
      ? api.initiateVersion(assetId, ingestPayload)
      : api.initiateIngest(ingestPayload)), ctx);

  // El asset ya esta reservado en el servidor. Se avisa antes de subir nada
  // para que, si esto se interrumpe, el reintento continue sobre este mismo
  // asset en lugar de crear uno paralelo.
  if (!assetId) onReserved(ingest.assetId);

  // La version queda anunciada en cuanto existe para que un reintento la
  // retome en vez de abrir otra y dejar los segmentos de esta inalcanzables.
  if (!resumed) onVersionOpen(ingest.versionId);

  // Los que ya estan arriba con el tamano correcto no se vuelven a mandar, pero
  // sí cuentan como subidos: si no, la barra arrancaria en 0% y saltaria al
  // 90% de golpe, y el usuario no sabria si esta reanudando o empezando.
  const skip = resumed ? resumed.alreadyUploaded : new Set<string>();
  const pending = skip.size > 0 ? files.filter((file) => !skip.has(file.path)) : files;

  let uploadedFiles = files.length - pending.length;
  let uploadedBytes = files.reduce((sum, f) => (skip.has(f.path) ? sum + f.sizeBytes : sum), 0);

  const emit = () => onProgress({
    phase: 'uploading',
    totalFiles: files.length,
    totalBytes,
    uploadedFiles,
    uploadedBytes,
    percent: totalBytes > 0 ? Math.min(99, Math.floor((uploadedBytes / totalBytes) * 100)) : 0
  });

  if (uploadedFiles > 0) emit();

  try {
    for (let start = 0; start < pending.length; start += PRESIGN_BATCH_SIZE) {
      checkpoint(control);

      const chunk = pending.slice(start, start + PRESIGN_BATCH_SIZE);

      // Se firma justo antes de subir el lote: las URLs caducan y firmarlas
      // todas al principio dejaria las ultimas vencidas en un video largo.
      const sign = async (batch: UploadFile[]): Promise<UploadTarget[]> => {
        const { targets }: { targets: UploadTarget[] } = await withReconnect(() => api.presignBatch(
          ingest.versionId,
          batch.map((f) => ({ path: f.path, size_bytes: f.sizeBytes }))
        ), ctx);
        return targets;
      };
      const signedAt = Date.now();
      const byPath = new Map<string, UploadTarget>((await sign(chunk)).map((target) => [target.path, target]));

      const uploadOne = async (file: UploadFile): Promise<void> => {
        checkpoint(control);
        const target = byPath.get(file.path);
        if (!target) throw new Error(`El servidor no firmo ${file.path}`);

        const resign = async (): Promise<UploadTarget | null> => (await sign([file]))[0] ?? null;
        await putWithRetry(target, file, ctx, resign, signedAt);

        uploadedFiles += 1;
        uploadedBytes += file.sizeBytes;
        emit();
      };

      // Aunque el master este al final del arreglo, un pool concurrente puede
      // empezar a subirlo antes de que terminen los segmentos del mismo lote.
      // Se separa explicitamente para que sea el ultimo PUT real.
      const master = chunk.find((file) => file.path === MASTER_NAME);
      const content = master ? chunk.filter((file) => file !== master) : chunk;
      await runPool(content, uploadOne, CONCURRENCY);
      if (master) await uploadOne(master);
    }

    onProgress({ phase: 'finishing', totalFiles: files.length, totalBytes, uploadedFiles, uploadedBytes, percent: 99 });

    // Se informa el total real de la carpeta, no solo lo transferido en este
    // intento: el servidor lo guarda como el peso del video.

    // Si la respuesta se pierde por un corte, repetir es seguro: el servidor
    // responde igual a una version que ya cerro.
    const done: { assetId: string; versionId: string; status: string; isPrivate?: boolean | null } =
      await withReconnect(() => api.completeIngest(ingest.versionId, totalBytes), ctx);

    onProgress({ phase: 'done', totalFiles: files.length, totalBytes, uploadedFiles, uploadedBytes, percent: 100 });

    return {
      assetId: done.assetId,
      versionId: done.versionId,
      status: done.status,
      isPrivate: done.isPrivate ?? null,
      s3Prefix: ingest.s3Prefix,
      totalFiles: files.length,
      totalBytes
    };
  } catch (error) {
    // Abortar cierra la version, y una version cerrada ya no se puede reanudar:
    // el reintento tendria que abrir otra, con otro prefijo, y los segmentos que
    // si llegaron quedarian inalcanzables. Por eso solo se aborta cuando no va a
    // haber reintento: al cancelar, para no dejar la version colgada en
    // "subiendo" para siempre.
    //
    // Una pausa, cerrar la app y un fallo reintentable dejan la version viva a
    // proposito. Si despues se cancela el trabajo o se quita de la lista, la
    // cola la descarta en el servidor (`discardVersion`): no hay barrido que
    // la recoja, asi que nadie mas lo haria.
    const message = error instanceof Error ? error.message : String(error);
    const cancelled = control.cancelled || message === 'cancelled';

    if (cancelled) {
      await (discard ?? api.abortIngest)(ingest.versionId);
    }
    throw error;
  }
}

module.exports = {
  CONCURRENCY,
  GLOBAL_PUT_LIMIT,
  putSlots,
  PRESIGN_BATCH_SIZE,
  MAX_ATTEMPTS,
  MAX_FILE_BYTES,
  MASTER_NAME,
  RECONNECT_DELAYS_MS,
  isConnectionLoss,
  collectFiles,
  orderForUpload,
  runPool,
  uploadHlsFolder
};
