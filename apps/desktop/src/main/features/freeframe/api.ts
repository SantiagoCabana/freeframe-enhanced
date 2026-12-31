'use strict';

/**
 * Cliente HTTP de FreeFrame.
 *
 * Usa el `fetch` nativo de Node 20 (incluido en Electron 32) para no sumar
 * dependencias: un modulo mas seria otro binario que revisar en cada build.
 *
 * El access token dura 15 minutos y una subida de dos mil archivos puede
 * pasarlos, asi que cada peticion sabe renovarse sola: ante un 401 pide un
 * token nuevo con el refresh y reintenta una vez. Un segundo 401 significa
 * que la sesion murio de verdad y hay que volver a entrar.
 *
 * Hay DOS destinos distintos:
 *
 *   - `baseUrl`   la API de FreeFrame: login, refresh, perfil, proyectos.
 *   - `ingestUrl` el servicio de ingesta HLS, que corre aparte.
 *
 * Ambos validan el mismo JWT porque comparten `JWT_SECRET`, asi que el token
 * emitido por FreeFrame sirve tal cual contra el sidecar. Separarlos permite
 * que la ingesta viva en otro contenedor y otro dominio sin tocar el login.
 */

const session = require('./session');

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type TargetService = 'api' | 'ingest';
type JsonRecord = Record<string, unknown>;

interface AuthedOptions {
  method?: HttpMethod;
  body?: unknown;
  /**
   * Cuerpo multipart. Es una funcion porque un FormData con archivo no se
   * puede reenviar: si el token vencio, el reintento arma uno nuevo.
   */
  form?: () => FormData;
  timeoutMs?: number;
  target?: TargetService;
}

interface IngestReservation {
  assetId: string;
  versionId: string;
  s3Prefix: string;
}

interface PresignFile {
  path: string;
  size_bytes: number;
}

interface PresignTarget {
  path: string;
  url: string;
  contentType: string;
  cacheControl: string | null;
}

interface PresignResult {
  targets: PresignTarget[];
  expiresIn: number | null;
}

interface CompleteResult {
  assetId: string;
  versionId: string;
  status: string;
  /** La versión quedó privada hasta que alguien la publique. Null si el servidor no lo informa. */
  isPrivate: boolean | null;
}

interface UploadedFile {
  path: string;
  sizeBytes: number;
}

interface UploadedState {
  versionId: string;
  assetId: string;
  s3Prefix: string;
  files: UploadedFile[];
}

interface ThumbnailTarget {
  assetId: string;
  versionId: string;
  thumbnailId: string;
  url: string;
  contentType: 'image/jpeg';
  cacheControl: string;
  maxBytes: number;
}

function record(value: unknown, label: string): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError(`Respuesta incompatible del servidor (${label}).`, 502, value);
  }
  return value as JsonRecord;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(`Respuesta incompatible del servidor: falta ${field}.`, 502, null);
  }
  return value;
}

function optionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function ingestReservation(value: unknown, label: string): IngestReservation {
  const data = record(value, label);
  return {
    assetId: requiredString(data.asset_id, 'asset_id'),
    versionId: requiredString(data.version_id, 'version_id'),
    s3Prefix: requiredString(data.s3_prefix, 's3_prefix')
  };
}

// Suficiente para una peticion de control. Las subidas a S3 usan su propio
// tiempo, mucho mas largo, porque mueven megabytes.
const REQUEST_TIMEOUT_MS = 30000;

/** Error con el status HTTP a la vista, para decidir sin parsear mensajes. */
class ApiError extends Error {
  status: number;
  body: unknown;
  /**
   * La peticion no llego a tener respuesta (sin red o sin tiempo). Se separa
   * del resto de los status 0 (sin sesion, URL invalida) porque solo este caso
   * se arregla esperando a que vuelva la conexion.
   */
  offline: boolean;
  /** Se agoto el tiempo de espera; distinto de un corte de conexion. */
  timedOut: boolean;

  constructor(message: string, status: number, body: unknown, offline = false, timedOut = false) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
    this.offline = offline;
    this.timedOut = timedOut;
  }
}

/**
 * Esperas antes de repetir una consulta GET que fallo por la red. Un corte
 * breve (socket reutilizado que el servidor ya cerro, DNS momentaneo) suele
 * resolverse al segundo intento. Mutable solo para que las pruebas no esperen.
 */
const networkRetry = { delaysMs: [1000, 2000] };

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Codigo del error de red de Node (ECONNRESET, ENOTFOUND...), si lo hay. */
function networkErrorCode(error: unknown): string {
  let current: unknown = error;
  for (let depth = 0; current && depth < 4; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && code) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return '';
}

/** Quita la barra final para que las concatenaciones no dupliquen `/`. */
function normalizeBaseUrl(baseUrl: unknown): string {
  return String(baseUrl || '').trim().replace(/\/+$/, '');
}

function validateServerUrl(value: unknown): string {
  let url: URL;
  try { url = new URL(String(value || '').trim()); }
  catch { throw new ApiError('Introduce una URL HTTPS válida.', 0, null); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new ApiError('La URL debe usar HTTPS y no incluir credenciales, parámetros ni fragmentos.', 0, null);
  }
  return normalizeBaseUrl(url.href);
}

/**
 * Deduce la direccion del servicio de ingesta a partir de la de la API.
 *
 * Solo se usa para sesiones guardadas antes de que existiera el campo
 * separado: convierte `freeframe-api.dominio` en `freeframe-ingest.dominio`,
 * que es la convencion sugerida en el README de despliegue. Si el nombre no
 * sigue ese patron devuelve cadena vacia y la interfaz pide el dato, porque
 * inventar una direccion daria un error de red confuso en vez de una
 * pregunta clara.
 */
function deriveIngestUrl(baseUrl: unknown): string {
  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) return '';
  return /-api\./.test(normalized) ? normalized.replace('-api.', '-ingest.') : '';
}

/**
 * Direccion del servicio de ingesta para la sesion actual.
 *
 * Se resuelve en cada llamada, no al guardar la sesion, para que una sesion
 * vieja sin el campo siga funcionando tras actualizar la app.
 */
function ingestBase(current: { ingestUrl?: string; baseUrl?: string } | null): string {
  const explicit = normalizeBaseUrl(current && current.ingestUrl);
  if (explicit) return explicit;

  const derived = deriveIngestUrl(current && current.baseUrl);
  if (derived) return derived;

  throw new ApiError(
    'Falta la direccion del servicio de ingesta. Vuelve a conectarte indicandola.',
    0,
    null
  );
}

/** `fetch` con timeout: sin esto una peticion colgada bloquea la cola. */
async function fetchWithTimeout(url: string, options: RequestInit = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new ApiError('La peticion tardo demasiado. Revisa tu conexion.', 0, null, true, true);
    }
    // Un fallo de red llega como TypeError generico; el motivo real va en
    // `cause.code` y es lo unico que permite distinguir un corte de un DNS.
    const message = error instanceof Error ? error.message : String(error);
    const code = networkErrorCode(error);
    const detail = code && !message.includes(code) ? `${message} (${code})` : message;
    throw new ApiError(`No se pudo conectar con el servidor: ${detail}`, 0, null, true);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Repite una consulta GET si la red fallo antes de obtener respuesta.
 *
 * Solo GET: repetir una escritura podria aplicarla dos veces. Tampoco se
 * repite un timeout, que ya espero bastante y triplicaria la demora.
 */
async function fetchWithRetry(url: string, options: RequestInit, timeoutMs: number | undefined, idempotent: boolean): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchWithTimeout(url, options, timeoutMs);
    } catch (error) {
      const delay = networkRetry.delaysMs[attempt];
      const retryable = idempotent && error instanceof ApiError && error.offline && !error.timedOut;
      if (!retryable || delay === undefined) throw error;
      await wait(delay);
    }
  }
}

/** Lee el cuerpo como JSON, o devuelve el texto si no lo es. */
async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * FastAPI devuelve el motivo en `detail`, que puede ser texto o la lista de
 * errores de validacion de Pydantic. Se aplana a algo legible.
 */
function describeError(status: number, body: unknown): string {
  if (body && typeof body === 'object' && 'detail' in body) {
    const detail = (body as JsonRecord).detail;
    if (typeof detail === 'string') return detail;
    if (Array.isArray(detail)) {
      return detail
        .map((item) => (item && typeof item === 'object' && 'msg' in item ? String((item as JsonRecord).msg) : JSON.stringify(item)))
        .join('; ');
    }
    return JSON.stringify(detail);
  }
  if (typeof body === 'string' && body) return body;
  return `Error HTTP ${status}`;
}

/** Login con email y contrasena. No persiste nada. */
async function login(baseUrl: string, email: string, password: string) {
  const url = `${normalizeBaseUrl(baseUrl)}/auth/login`;
  const response = await fetchWithTimeout(url, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });

  const body = await readBody(response);
  if (!response.ok) {
    // El 401 de este endpoint siempre es credenciales; el mensaje del
    // servidor esta en ingles y no aporta.
    if (response.status === 401) {
      throw new ApiError('Correo o contrasena incorrectos.', 401, body);
    }
    throw new ApiError(describeError(response.status, body), response.status, body);
  }

  const data = record(body, 'login');
  return {
    accessToken: requiredString(data.access_token, 'access_token'),
    refreshToken: requiredString(data.refresh_token, 'refresh_token'),
    needsPassword: Boolean(data.needs_password)
  };
}

/** Canjea el refresh token por un par nuevo. */
async function refresh(baseUrl: string, refreshToken: string) {
  const url = `${normalizeBaseUrl(baseUrl)}/auth/refresh`;
  const response = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: refreshToken })
  });

  const body = await readBody(response);
  if (!response.ok) {
    throw new ApiError('La sesion expiro. Vuelve a iniciar sesion.', response.status, body);
  }

  const data = record(body, 'renovación de sesión');
  return {
    accessToken: requiredString(data.access_token, 'access_token'),
    refreshToken: requiredString(data.refresh_token, 'refresh_token')
  };
}

/**
 * Peticion autenticada con renovacion automatica.
 *
 * `target` elige el destino: 'api' para FreeFrame, 'ingest' para el sidecar.
 *
 * La renovacion siempre se pide a FreeFrame aunque el 401 haya venido del
 * sidecar: el sidecar valida tokens pero no los emite.
 *
 * `retried` evita un bucle: si tras refrescar el token vuelve un 401, el
 * problema no es el token.
 */
async function authed(
  pathname: string,
  { method = 'GET', body = null, form, timeoutMs, target = 'api' }: AuthedOptions = {},
  retried = false
): Promise<unknown> {
  const current = session.get();
  if (!current) {
    throw new ApiError('No hay sesion activa.', 401, null);
  }

  const base = target === 'ingest' ? ingestBase(current) : normalizeBaseUrl(current.baseUrl);
  const url = `${base}${pathname}`;
  const headers: Record<string, string> = { Authorization: `Bearer ${current.accessToken}` };
  const options: RequestInit = { method, headers };

  if (form) {
    // Sin Content-Type: fetch lo arma con el limite del multipart.
    options.body = form();
  } else if (body !== null) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }

  const response = await fetchWithRetry(url, options, timeoutMs, method === 'GET' && !form);

  if (response.status === 401 && !retried) {
    const renewed = await refresh(current.baseUrl, current.refreshToken);
    session.updateTokens(renewed);
    return authed(pathname, {
      method,
      body,
      ...(form ? { form } : {}),
      target,
      ...(timeoutMs === undefined ? {} : { timeoutMs })
    }, true);
  }

  const parsed = await readBody(response);
  if (!response.ok) {
    throw new ApiError(describeError(response.status, parsed), response.status, parsed);
  }

  return parsed;
}

/** Datos del usuario logueado. Sirve para validar que la sesion sigue viva. */
function me() {
  return authed('/auth/me');
}

/** Proyectos visibles para el usuario. */
async function listProjects() {
  const rows = await authed('/projects');
  if (!Array.isArray(rows)) return [];
  return rows.map((value) => {
    const row = record(value, 'proyecto');
    return {
      id: requiredString(row.id, 'project.id'),
      name: requiredString(row.name, 'project.name'),
      role: typeof row.role === 'string' ? row.role : null,
      assetCount: typeof row.asset_count === 'number' ? row.asset_count : 0,
      storageBytes: optionalNumber(row.storage_bytes) ?? 0
    };
  });
}

/** Espacio que ocupa toda la instancia y su limite (0 = sin limite). */
async function storageUsage() {
  const row = record(await authed('/instance/settings'), 'almacenamiento');
  return {
    usedBytes: Math.max(0, optionalNumber(row.storage_used_bytes) ?? 0),
    limitBytes: Math.max(0, optionalNumber(row.storage_limit_bytes) ?? 0)
  };
}

function createProject(name: string, projectType = 'team') {
  return authed('/projects', {
    method: 'POST',
    body: { name, project_type: projectType }
  });
}

function deleteProject(projectId: string) {
  return authed(`/projects/${projectId}`, { method: 'DELETE' });
}

/** Formatos de portada que acepta el servidor (igual que la web). */
const POSTER_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
};
const MAX_POSTER_BYTES = 10 * 1024 * 1024;

interface ProjectChanges {
  name?: string;
  description?: string | null;
  isPublic?: boolean;
}

function toProjectDetails(value: unknown) {
  const row = record(value, 'proyecto');
  return {
    id: requiredString(row.id, 'project.id'),
    name: requiredString(row.name, 'project.name'),
    description: typeof row.description === 'string' ? row.description : null,
    isPublic: row.is_public === true,
    posterUrl: typeof row.poster_url === 'string' && /^https?:\/\//i.test(row.poster_url) ? row.poster_url : null,
    role: typeof row.role === 'string' ? row.role : null,
    assetCount: optionalNumber(row.asset_count) ?? 0,
    storageBytes: optionalNumber(row.storage_bytes) ?? 0,
    memberCount: optionalNumber(row.member_count) ?? 0
  };
}

async function getProject(projectId: string) {
  return toProjectDetails(await authed(`/projects/${projectId}`));
}

async function updateProject(projectId: string, changes: ProjectChanges) {
  const body: JsonRecord = {};
  if (changes.name !== undefined) body.name = changes.name;
  if (changes.description !== undefined) body.description = changes.description || null;
  if (changes.isPublic !== undefined) body.is_public = changes.isPublic;
  return toProjectDetails(await authed(`/projects/${projectId}`, { method: 'PATCH', body }));
}

/**
 * Sube la portada del proyecto. El archivo se valida aca (formato y peso)
 * para no mandar 10 MB y recibir un rechazo.
 */
async function uploadProjectPoster(projectId: string, filePath: string) {
  const fs = require('fs');
  const path = require('path');
  const extension = path.extname(filePath).toLowerCase();
  const type = POSTER_TYPES[extension];
  if (!type) throw new ApiError('La portada debe ser JPG, PNG, WebP o GIF.', 400, null);
  const stats = fs.statSync(filePath);
  if (stats.size > MAX_POSTER_BYTES) throw new ApiError('La portada debe pesar menos de 10 MB.', 400, null);
  const data = fs.readFileSync(filePath);
  const name = `portada${extension}`;
  const form = () => {
    const payload = new FormData();
    payload.append('file', new Blob([data], { type }), name);
    return payload;
  };
  return toProjectDetails(await authed(`/projects/${projectId}/poster`, { method: 'POST', form, timeoutMs: 120_000 }));
}

async function removeProjectPoster(projectId: string) {
  await authed(`/projects/${projectId}/poster`, { method: 'DELETE' });
  return { removed: true as const };
}

async function listDeletedProjects() {
  const data = record(await authed('/hls-ingest/projects/trash', { target: 'ingest' }), 'papelera de proyectos');
  if (!Array.isArray(data.projects)) throw new ApiError('La respuesta no contiene projects.', 0, data);
  const projects = data.projects.map((value) => {
    const row = record(value, 'proyecto eliminado');
    return {
      id: requiredString(row.id, 'project.id'),
      name: requiredString(row.name, 'project.name'),
      role: 'owner',
      deleted_at: typeof row.deleted_at === 'string' ? row.deleted_at : null
    };
  });
  return {
    projects,
    purgedAssetIds: Array.isArray(data.purged_asset_ids)
      ? data.purged_asset_ids.filter((value): value is string => typeof value === 'string')
      : [],
    // Las carpetas de la papelera las sigue listando FreeFrame, que no conoce la
    // marca de purgado del sidecar. Sin esta lista reaparecian al recargar.
    purgedFolderIds: Array.isArray(data.purged_folder_ids)
      ? data.purged_folder_ids.filter((value): value is string => typeof value === 'string')
      : [],
    retentionDays: optionalNumber(data.retention_days) || 30
  };
}

async function restoreProject(projectId: string) {
  const row = record(await authed(`/hls-ingest/projects/${projectId}/restore`, {
    method: 'POST', body: {}, target: 'ingest'
  }), 'restauración de proyecto');
  return {
    id: requiredString(row.id, 'project.id'),
    name: requiredString(row.name, 'project.name'),
    role: 'owner'
  };
}

function queryPath(pathname: string, params: Record<string, unknown> = {}): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
  }
  const suffix = query.toString();
  return suffix ? `${pathname}?${suffix}` : pathname;
}

function listAssets(projectId: string, folderId = 'root') {
  return authed(queryPath(`/projects/${projectId}/assets`, { folder_id: folderId }));
}

function getAsset(assetId: string) { return authed(`/assets/${assetId}`); }
async function getAssetStream(assetId: string, versionId?: string | null): Promise<{ url: string }> {
  const path = queryPath(`/assets/${assetId}/stream`, { version_id: versionId });
  const data = record(await authed(path), 'reproducción del video');
  const streamUrl = requiredString(data.url, 'stream.url');
  const current = session.get();
  if (!current) throw new ApiError('No hay sesión activa.', 401, null);
  return { url: new URL(streamUrl, `${normalizeBaseUrl(current.baseUrl)}/`).toString() };
}
function listVersions(assetId: string) { return authed(`/assets/${assetId}/versions`); }
function publishVersion(assetId: string, versionId: string) {
  return authed(`/assets/${assetId}/published-version`, { method: 'PUT', body: { version_id: versionId } });
}
function listRecentVideos(skip = 0, limit = 20) {
  return authed(queryPath('/me/recent-videos', { skip, limit }));
}
/**
 * Informa de la cola de publicacion para que el resto del proyecto la vea.
 *
 * Se manda la cola ENTERA, no los cambios: si un informe se pierde por un
 * corte de red, el siguiente corrige la vista en vez de dejarla desfasada para
 * siempre. Un trabajo que deja de aparecer es uno que salio de la cola.
 */
function reportDesktopJobs(jobs: unknown[]) {
  return authed('/desktop-jobs', { method: 'PUT', body: { jobs } });
}
function updateAsset(assetId: string, changes: unknown) {
  return authed(`/assets/${assetId}`, { method: 'PATCH', body: changes });
}
function deleteAsset(assetId: string) { return authed(`/assets/${assetId}`, { method: 'DELETE' }); }
function moveAsset(assetId: string, folderId: string | null) {
  return authed(`/assets/${assetId}/move`, { method: 'PATCH', body: { folder_id: folderId || null } });
}
function listFolders(projectId: string, parentId = 'root') {
  return authed(queryPath(`/projects/${projectId}/folders`, { parent_id: parentId }));
}
function folderTree(projectId: string) { return authed(`/projects/${projectId}/folder-tree`); }
function createFolder(projectId: string, name: string, parentId: string | null) {
  return authed(`/projects/${projectId}/folders`, {
    method: 'POST', body: { name, parent_id: parentId || null }
  });
}
function updateFolder(folderId: string, changes: unknown) {
  return authed(`/folders/${folderId}`, { method: 'PATCH', body: changes });
}
function deleteFolder(folderId: string) { return authed(`/folders/${folderId}`, { method: 'DELETE' }); }
function listTrash(projectId: string) { return authed(`/projects/${projectId}/trash?limit=100`); }
function restoreAsset(assetId: string) { return authed(`/assets/${assetId}/restore`, { method: 'POST' }); }
function restoreFolder(folderId: string) { return authed(`/folders/${folderId}/restore`, { method: 'POST' }); }

function listShareLinks(projectId: string, search = '') {
  return authed(queryPath(`/projects/${projectId}/share-links`, { search }));
}
/** Enlaces compartidos que apuntan a un asset concreto. */
function listAssetShares(assetId: string) { return authed(`/assets/${assetId}/shares`); }

function shareDetails(token: string) { return authed(`/share/${encodeURIComponent(token)}/details`); }
function createShare(targetType: 'asset' | 'folder' | 'project', targetId: string, body: unknown) {
  const paths = {
    asset: `/assets/${targetId}/share`,
    folder: `/folders/${targetId}/share`,
    project: `/projects/${targetId}/share`
  };
  if (!paths[targetType]) throw new ApiError('Tipo de elemento no válido.', 0, null);
  return authed(paths[targetType], { method: 'POST', body });
}
function updateShare(token: string, changes: unknown) {
  return authed(`/share/${encodeURIComponent(token)}`, { method: 'PATCH', body: changes });
}
function deleteShare(token: string) {
  return authed(`/share/${encodeURIComponent(token)}`, { method: 'DELETE' });
}

// --- Ingesta de HLS ---------------------------------------------------------
// Todo lo que sigue va al sidecar, no a FreeFrame.

/** Reserva el asset y devuelve el prefijo del bucket donde subir. */
async function initiateIngest(payload: JsonRecord): Promise<IngestReservation> {
  const data = await authed('/hls-ingest/initiate', {
    method: 'POST',
    body: payload,
    target: 'ingest'
  });
  return ingestReservation(data, 'inicio de ingesta');
}

async function initiateVersion(assetId: string, payload: JsonRecord): Promise<IngestReservation> {
  const data = await authed(`/hls-ingest/assets/${assetId}/versions`, {
    method: 'POST', body: payload, target: 'ingest'
  });
  return ingestReservation(data, 'nueva versión');
}

async function search(query: string) {
  const data = await authed(`/hls-ingest/search?q=${encodeURIComponent(query)}`, {
    method: 'GET', target: 'ingest'
  });
  const body = record(data, 'búsqueda global');
  if (!Array.isArray(body.results)) throw new ApiError('Respuesta incompatible del servidor: falta results.', 502, data);
  return body.results.map((value) => {
    const item = record(value, 'resultado de búsqueda');
    const kind = requiredString(item.kind, 'result.kind');
    if (!['video', 'folder', 'project'].includes(kind)) {
      throw new ApiError('Respuesta incompatible del servidor: result.kind no es válido.', 502, data);
    }
    return {
      id: requiredString(item.id, 'result.id'),
      name: requiredString(item.name, 'result.name'),
      kind,
      status: typeof item.status === 'string' ? item.status : '',
      project_id: requiredString(item.project_id, 'asset.project_id'),
      project_name: requiredString(item.project_name, 'asset.project_name'),
      folder_id: typeof item.folder_id === 'string' ? item.folder_id : null,
      folder_name: typeof item.folder_name === 'string' ? item.folder_name : null,
      folder_path: Array.isArray(item.folder_path) ? item.folder_path : [],
      updated_at: typeof item.updated_at === 'string' ? item.updated_at : ''
    };
  });
}

/** Firma un lote de URLs PUT. */
async function presignBatch(versionId: string, files: PresignFile[]): Promise<PresignResult> {
  const data = await authed('/hls-ingest/presign-batch', {
    method: 'POST',
    body: { version_id: versionId, files },
    target: 'ingest'
  });

  const body = record(data, 'firmas de subida');
  if (!Array.isArray(body.targets)) {
    throw new ApiError('Respuesta incompatible del servidor: falta targets.', 502, data);
  }
  return {
    targets: body.targets.map((value) => {
      const target = record(value, 'destino firmado');
      return {
      path: requiredString(target.path, 'target.path'),
      url: requiredString(target.url, 'target.url'),
      contentType: requiredString(target.content_type, 'target.content_type'),
      // El firmante no graba las cabeceras en el objeto; hay que reenviarlas
      // en el PUT. Un servidor viejo no lo manda: ahi se sube sin cache.
      cacheControl: typeof target.cache_control === 'string' ? target.cache_control : null
    };
    }),
    expiresIn: optionalNumber(body.expires_in)
  };
}

/**
 * Archivos que el bucket ya tiene para una version abierta.
 *
 * Solo sirve para reanudar: si el servidor no conoce la ruta (instalacion vieja)
 * o la version ya se cerro, se devuelve lista vacia y la subida reenvia todo.
 * Perder tiempo reenviando es molesto; abortar un reintento por esto seria peor.
 */
async function listUploadedFiles(versionId: string): Promise<UploadedState> {
  const data = await authed(`/hls-ingest/versions/${versionId}/uploaded`, {
    method: 'GET',
    target: 'ingest'
  });

  const body = record(data, 'archivos ya subidos');
  const files = Array.isArray(body.files)
    ? body.files.map((value) => {
      const file = record(value, 'archivo subido');
      return {
        path: requiredString(file.path, 'uploaded.path'),
        sizeBytes: optionalNumber(file.size_bytes) || 0
      };
    })
    : [];

  return {
    versionId: requiredString(body.version_id, 'uploaded.version_id'),
    assetId: requiredString(body.asset_id, 'uploaded.asset_id'),
    s3Prefix: requiredString(body.s3_prefix, 'uploaded.s3_prefix'),
    files
  };
}

/** Marca la version reproducible tras verificar el master en el bucket. */
async function completeIngest(versionId: string, uploadedBytes: number): Promise<CompleteResult> {
  const data = await authed('/hls-ingest/complete', {
    method: 'POST',
    body: { version_id: versionId, uploaded_bytes: uploadedBytes },
    target: 'ingest'
  });

  const body = record(data, 'finalización de ingesta');
  return {
    assetId: requiredString(body.asset_id, 'asset_id'),
    versionId: requiredString(body.version_id, 'version_id'),
    status: requiredString(body.status, 'status'),
    isPrivate: typeof body.is_private === 'boolean' ? body.is_private : null
  };
}

async function presignThumbnail(assetId: string): Promise<ThumbnailTarget> {
  const data = await authed(`/hls-ingest/assets/${assetId}/thumbnail/presign`, {
    method: 'POST', body: {}, target: 'ingest'
  });
  const body = record(data, 'firma de miniatura');
  return {
    assetId: requiredString(body.asset_id, 'asset_id'),
    versionId: requiredString(body.version_id, 'version_id'),
    thumbnailId: requiredString(body.thumbnail_id, 'thumbnail_id'),
    url: requiredString(body.upload_url, 'upload_url'),
    contentType: 'image/jpeg',
    cacheControl: requiredString(body.cache_control, 'cache_control'),
    maxBytes: optionalNumber(body.max_bytes) || 10 * 1024 * 1024
  };
}

async function completeThumbnail(assetId: string, versionId: string, thumbnailId: string, source: 'frame' | 'upload') {
  const data = await authed(`/hls-ingest/assets/${assetId}/thumbnail/complete`, {
    method: 'POST', body: { version_id: versionId, thumbnail_id: thumbnailId, source }, target: 'ingest'
  });
  const body = record(data, 'confirmación de miniatura');
  return {
    assetId: requiredString(body.asset_id, 'asset_id'),
    versionId: requiredString(body.version_id, 'version_id'),
    thumbnailId: requiredString(body.thumbnail_id, 'thumbnail_id'),
    thumbnailKey: requiredString(body.thumbnail_key, 'thumbnail_key'),
    sizeBytes: optionalNumber(body.size_bytes) || 0
  };
}

async function thumbnailHistory(assetId: string) {
  const data = await authed(`/hls-ingest/assets/${assetId}/thumbnail/history`, {
    method: 'GET', target: 'ingest'
  });
  const body = record(data, 'historial de miniaturas');
  if (!Array.isArray(body.thumbnails)) throw new ApiError('Respuesta incompatible del servidor: falta thumbnails.', 502, data);
  return body.thumbnails.map((value) => {
    const item = record(value, 'miniatura');
    const source = item.source === 'frame' || item.source === 'upload' ? item.source : 'generated';
    return {
      id: requiredString(item.id, 'thumbnail.id'),
      versionId: requiredString(item.version_id, 'thumbnail.version_id'),
      url: requiredString(item.url, 'thumbnail.url'),
      sizeBytes: optionalNumber(item.size_bytes) || 0,
      source,
      isActive: item.is_active === true,
      createdAt: requiredString(item.created_at, 'thumbnail.created_at')
    };
  });
}

async function activateThumbnail(assetId: string, thumbnailId: string) {
  const data = await authed(`/hls-ingest/assets/${assetId}/thumbnail/activate`, {
    method: 'POST', body: { thumbnail_id: thumbnailId }, target: 'ingest'
  });
  const body = record(data, 'activación de miniatura');
  return {
    assetId: requiredString(body.asset_id, 'asset_id'),
    versionId: typeof body.version_id === 'string' ? body.version_id : '',
    thumbnailId: requiredString(body.thumbnail_id, 'thumbnail_id'),
    thumbnailKey: requiredString(body.thumbnail_key, 'thumbnail_key'),
    sizeBytes: optionalNumber(body.size_bytes) || 0
  };
}

/**
 * Borrado definitivo de un video que ya esta en la papelera: el sidecar valida
 * que las claves pertenezcan al asset y recien ahi las saca del bucket.
 */
async function purgeAsset(assetId: string) {
  const data = await authed(`/hls-ingest/assets/${assetId}/purge`, {
    method: 'POST', body: {}, target: 'ingest'
  });
  const body = record(data, 'borrado definitivo');
  const prefixes = Array.isArray(body.prefixes)
    ? body.prefixes.filter((value): value is string => typeof value === 'string')
    : [];
  return {
    assetId: requiredString(body.asset_id, 'asset_id'),
    deletedObjects: optionalNumber(body.deleted_objects) || 0,
    failedObjects: optionalNumber(body.failed_objects) || 0,
    prefixes
  };
}

async function purgeProject(projectId: string) {
  const data = await authed(`/hls-ingest/projects/${projectId}/purge`, {
    method: 'POST', body: {}, target: 'ingest'
  });
  const body = record(data, 'borrado definitivo del proyecto');
  return {
    projectId: requiredString(body.project_id, 'project_id'),
    deletedObjects: optionalNumber(body.deleted_objects) || 0,
    failedObjects: optionalNumber(body.failed_objects) || 0,
    prefixes: Array.isArray(body.prefixes)
      ? body.prefixes.filter((value): value is string => typeof value === 'string')
      : []
  };
}

/**
 * Borrado definitivo de una carpeta de la papelera, con los videos de dentro.
 *
 * Una carpeta no tiene prefijo propio en el bucket, asi que el sidecar recorre
 * su subarbol y purga asset por asset. Si una sola clave no cuadra, no borra
 * nada y responde error.
 */
async function purgeFolder(folderId: string) {
  const data = await authed(`/hls-ingest/folders/${folderId}/purge`, {
    method: 'POST', body: {}, target: 'ingest'
  });
  const body = record(data, 'borrado definitivo de la carpeta');
  return {
    folderId: requiredString(body.folder_id, 'folder_id'),
    projectId: requiredString(body.project_id, 'project_id'),
    deletedAssets: optionalNumber(body.deleted_assets) || 0,
    deletedObjects: optionalNumber(body.deleted_objects) || 0,
    failedObjects: optionalNumber(body.failed_objects) || 0,
    prefixes: Array.isArray(body.prefixes)
      ? body.prefixes.filter((value): value is string => typeof value === 'string')
      : []
  };
}

/**
 * Descarta una subida cancelada: el servidor borra su carpeta en el bucket y
 * sus filas. Nunca lanza: si falla, la cancelacion local sigue adelante.
 */
async function abortIngest(versionId: string): Promise<boolean> {
  return (await discardIngest(versionId)) === 'discarded';
}

/**
 * Igual que `abortIngest`, pero dice si vale la pena volver a intentarlo.
 *
 * - `discarded`: el servidor borro la version.
 * - `gone`: ya no hay nada que borrar (no existe, ya se publico hace rato o no
 *   es de este usuario). Insistir no cambiaria la respuesta.
 * - `retry`: no hubo respuesta util (sin red, servidor caido, sesion vencida).
 *   La version sigue ocupando espacio y hay que pedirlo de nuevo mas tarde.
 */
async function discardIngest(versionId: string): Promise<'discarded' | 'gone' | 'retry'> {
  try {
    await authed('/hls-ingest/abort', {
      method: 'POST',
      body: { version_id: versionId },
      target: 'ingest'
    });
    return 'discarded';
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 0;
    console.error('[freeframe] abort fallido:', error instanceof Error ? error.message : String(error));
    if (status === 403 || status === 404 || status === 409 || status === 422) return 'gone';
    return 'retry';
  }
}

/**
 * Verifica que el servicio de ingesta este en pie y responda.
 *
 * Recibe la direccion del sidecar, no la de FreeFrame.
 *
 * Se llama sin token a proposito: un 404 significa que la ruta no existe
 * (direccion equivocada, o apuntando a FreeFrame en vez de al sidecar),
 * mientras que 401/403/422 confirman que el endpoint esta ahi y solo falta
 * autenticarse. Distinguirlo evita un diagnostico confuso mas tarde.
 */
async function checkIngestEndpoint(ingestUrl: string): Promise<{ available: boolean; status?: number; reason?: string }> {
  const base = normalizeBaseUrl(ingestUrl);
  if (!base) {
    return { available: false, reason: 'Falta la direccion del servicio de ingesta.' };
  }

  try {
    const response = await fetchWithTimeout(`${base}/hls-ingest/initiate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    }, 15000);

    if (response.status === 404 || response.status >= 500) {
      return {
        available: false,
        reason: response.status === 404
          ? 'La direccion responde pero no ofrece la ruta de ingesta.'
          : `El servicio de ingesta no esta disponible (HTTP ${response.status}).`
      };
    }
    return { available: true, status: response.status };
  } catch (error) {
    return { available: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Comprueba que una direccion es un servidor de FreeFrame y averigua su web.
 *
 * Se pregunta antes de guardar el servidor, sin token: asi una direccion mal
 * escrita se detecta en el dialogo y no despues, al intentar entrar. La
 * respuesta tambien trae la direccion de la web, que la app usa para los
 * enlaces "Abrir en FreeFrame".
 */
async function probeServer(baseUrl: string): Promise<{ apiUrl: string; webUrl: string | null }> {
  const apiUrl = validateServerUrl(baseUrl);
  let response: Response;
  try {
    response = await fetchWithTimeout(`${apiUrl}/hls-ingest/desktop-server`, {
      method: 'GET',
      redirect: 'manual'
    }, 15000);
  } catch {
    throw new ApiError('No se pudo conectar con esa dirección. Revisa que esté bien escrita y que tengas conexión.', 0, null, true);
  }
  const body = await readBody(response);
  const record = body && typeof body === 'object' ? body as JsonRecord : null;
  if (!response.ok || !record || record.name !== 'FreeFrame') {
    throw new ApiError('Esa dirección responde, pero no es un servidor de FreeFrame.', response.status, body);
  }
  // Solo una direccion web normal: se abre en el navegador del usuario.
  const raw = typeof record.web_url === 'string' ? record.web_url.trim() : '';
  const webUrl = /^https?:\/\/[^\s/?#@]+(\/[^\s?#]*)?$/i.test(raw) ? raw.replace(/\/+$/, '') : null;
  return { apiUrl, webUrl };
}

/** Estado del sidecar sin autenticacion. Util para diagnosticar. */
async function ingestHealth(ingestUrl: string): Promise<{ ok: boolean; status?: number; body?: unknown; reason?: string }> {
  const base = normalizeBaseUrl(ingestUrl);
  if (!base) return { ok: false, reason: 'Falta la direccion del servicio de ingesta.' };

  try {
    const response = await fetchWithTimeout(`${base}/health`, { method: 'GET' }, 10000);
    const body = await readBody(response);
    return { ok: response.ok, status: response.status, body };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

module.exports = {
  ApiError,
  REQUEST_TIMEOUT_MS,
  networkRetry,
  networkErrorCode,
  normalizeBaseUrl,
  validateServerUrl,
  deriveIngestUrl,
  ingestBase,
  describeError,
  fetchWithTimeout,
  probeServer,
  login,
  refresh,
  authed,
  me,
  listProjects,
  storageUsage,
  createProject,
  deleteProject,
  getProject,
  updateProject,
  uploadProjectPoster,
  removeProjectPoster,
  listDeletedProjects,
  restoreProject,
  listAssets,
  search,
  getAsset,
  getAssetStream,
  listVersions,
  publishVersion,
  listRecentVideos,
  reportDesktopJobs,
  updateAsset,
  deleteAsset,
  moveAsset,
  listFolders,
  folderTree,
  createFolder,
  updateFolder,
  deleteFolder,
  listTrash,
  restoreAsset,
  restoreFolder,
  purgeAsset,
  purgeProject,
  purgeFolder,
  listShareLinks,
  listAssetShares,
  shareDetails,
  createShare,
  updateShare,
  deleteShare,
  initiateIngest,
  initiateVersion,
  presignBatch,
  listUploadedFiles,
  completeIngest,
  presignThumbnail,
  completeThumbnail,
  thumbnailHistory,
  activateThumbnail,
  abortIngest,
  discardIngest,
  checkIngestEndpoint,
  ingestHealth
};
