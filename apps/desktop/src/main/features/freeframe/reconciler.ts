'use strict';

import type { AssetSummary, FolderSummary, ProjectSummary, VideoDto, VideoId } from '../../../shared/contracts/index.js';

interface LocalFingerprint {
  videoId: VideoId;
  title: string;
  titles: Set<string>;
  filenames: Set<string>;
  durationSec: number | null;
  width: number | null;
  height: number | null;
}

interface RemoteFingerprint {
  assetId: string;
  projectId: string | null;
  name: string;
  titles: Set<string>;
  filenames: Set<string>;
  durationSec: number | null;
  width: number | null;
  height: number | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? 'Error desconocido');
}

/**
 * Reconciliacion entre el historial local y lo que ya vive en FreeFrame.
 *
 * PARA QUE EXISTE
 * ---------------
 * La relacion "este video local es aquel asset remoto" vive en la tabla
 * `uploads`. Se pierde en casos reales y frecuentes: la app se reinstala, la
 * base se archiva por corrupcion, el usuario borra el historial y despues
 * recupera las carpetas con "Actualizar historial", o la subida termino bien
 * del lado del servidor pero la app se cerro antes de escribir el resultado.
 * En todos esos casos la tarjeta dice "Sin subir" aunque el video ya este
 * publicado, y el usuario lo vuelve a subir creando un duplicado.
 *
 * Este modulo repara ese vinculo comparando lo local con lo remoto.
 *
 * CUANDO CORRE
 * ------------
 * NUNCA solo. Unicamente cuando el usuario pulsa "Actualizar historial", y
 * despues del escaneo local. Entrar o volver a la pestaña Historial no dispara
 * nada: son decenas de peticiones y el usuario no pidio hablar con el servidor.
 *
 * FILOSOFIA DE EMPAREJAMIENTO
 * ---------------------------
 * Un falso positivo es mucho peor que un falso negativo. Vincular mal deja al
 * usuario mirando el video equivocado en FreeFrame y le impide volver a subir
 * el suyo; no vincular solo mantiene el boton "Subir" donde ya estaba. De ahi
 * las cuatro reglas, todas inclinadas a NO emparejar ante la menor duda:
 *
 *   1. IDENTIDAD. Hace falta que coincida un texto: titulo o nombre de archivo
 *      original. Los datos tecnicos por si solos no identifican nada, miles de
 *      videos comparten 1920x1080 y una duracion parecida.
 *
 *   2. CORROBORACION NUMERICA. El texto cuenta como UNA sola señal aunque
 *      coincidan titulo y nombre de archivo a la vez: suelen ser el mismo dato
 *      escrito dos veces. La confirmacion tiene que venir de otro lado, de la
 *      duracion o de la resolucion. Sin ningun dato tecnico comparable no se
 *      vincula, por identico que sea el nombre.
 *
 *   3. VETO. Si el dato tecnico mas fiable que se puede comparar contradice,
 *      se descarta aunque el titulo sea exacto.
 *
 *   4. UNICIDAD EN AMBOS SENTIDOS. Si un video local encaja con dos assets, o
 *      dos videos locales encajan con el mismo asset, no se vincula ninguno.
 *      Un asset ya vinculado a otra conversion esta reservado y ni se ofrece.
 *
 * Las funciones de decision son puras a proposito: lo dificil de esto es
 * decidir, y una decision sin entrada/salida se puede probar de verdad.
 */

// La duracion local sale del probe del archivo fuente; la remota se guardo en
// el ingest desde ese mismo probe. Pero un historial reconstruido desde disco
// la calcula sumando los #EXTINF del HLS, que redondea por segmento: de ahi la
// tolerancia. El componente proporcional cubre los videos largos.
const DURATION_TOLERANCE_SEC = 1.5;
const DURATION_TOLERANCE_RATIO = 0.01;

// Un texto de una o dos letras coincide por casualidad demasiado seguido.
const MIN_SIGNIFICANT_LENGTH = 3;

// Topes de exploracion remota. Si se superan, la vista del servidor queda
// incompleta y una coincidencia "unica" podria serlo solo porque falta el
// duplicado que la haria ambigua. En ese caso se aborta sin escribir nada.
const MAX_PROJECTS = 60;
const MAX_FOLDERS_PER_PROJECT = 200;
const MAX_REMOTE_ASSETS = 4000;

// Tope de assets a los que se les piden los datos tecnicos. Solo entran los
// que ya coincidieron por texto, asi que en la practica son unos pocos.
const MAX_HYDRATIONS = 120;

/** Quita acentos y la ñ para que "Ñandú" y "nandu" sean el mismo texto. */
function stripAccents(value: unknown): string {
  return String(value == null ? '' : value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[ñÑ]/g, 'n');
}

/**
 * Forma canonica de un texto para comparar.
 * Minusculas, sin acentos y con cualquier separador colapsado a un espacio:
 * "Mi_Video - Final (2)" y "mi video final 2" convergen.
 */
function normalizeText(value: unknown): string {
  return stripAccents(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Ultimo tramo de una ruta, con separadores de los dos sistemas.
 * `path.basename` de Node en Linux no parte "C:\Users\a\v.mp4", y el campo
 * `original_filename` del servidor guarda la ruta que mando el escritorio, que
 * pudo ser de Windows.
 */
function baseName(value: unknown): string {
  const parts = String(value == null ? '' : value).split(/[\\/]/);
  return parts[parts.length - 1] || '';
}

/** Nombre de archivo sin extension y normalizado. */
function normalizeFilename(value: unknown): string {
  return normalizeText(baseName(value).replace(/\.[^.]+$/, ''));
}

/** Descarta textos vacios o demasiado cortos para significar algo. */
function significant(value: unknown): value is string {
  return typeof value === 'string' && value.length >= MIN_SIGNIFICANT_LENGTH;
}

function addIfSignificant(set: Set<string>, value: string): void {
  if (significant(value)) set.add(value);
}

function toPositiveNumber(value: unknown): number | null {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

/**
 * Señales comparables de un video del historial local.
 *
 * `titles` junta las tres formas con las que el video pudo llamarse: el titulo
 * del registro, el slug de la carpeta y el nombre del archivo fuente. Al
 * publicar se pide un titulo editable, asi que el nombre remoto puede venir de
 * cualquiera de las tres.
 *
 * `filenames` es mas estrecho a proposito: solo el archivo de origen real, que
 * es lo que el uploader manda como `original_filename`.
 */
function localFingerprint(video: VideoDto): LocalFingerprint {
  const titles = new Set<string>();
  for (const candidate of [video.title, video.slug, baseName(video.sourcePath)]) {
    addIfSignificant(titles, normalizeText(candidate));
    addIfSignificant(titles, normalizeFilename(candidate));
  }

  const filenames = new Set<string>();
  addIfSignificant(filenames, normalizeFilename(video.sourcePath));

  return {
    videoId: video.id,
    title: video.title || video.slug || '',
    titles,
    filenames,
    durationSec: toPositiveNumber(video.durationSec),
    width: toPositiveNumber(video.width),
    height: toPositiveNumber(video.height)
  };
}

/**
 * Señales comparables de un asset remoto.
 *
 * Los datos tecnicos viven en el primer `media_file` de la ultima version. El
 * listado de carpeta no siempre los trae; cuando faltan, la huella queda con
 * `durationSec`/`width`/`height` en null y el emparejamiento no puede
 * confirmarse hasta que se pidan aparte (ver `hydrate`).
 */
function remoteFingerprint(asset: AssetSummary, projectId?: string | null): RemoteFingerprint {
  const version = (asset && asset.latest_version) || {};
  const file = (Array.isArray(version.files) && version.files[0]) || {};

  const titles = new Set<string>();
  addIfSignificant(titles, normalizeText(asset && asset.name));
  addIfSignificant(titles, normalizeFilename(asset && asset.name));

  const filenames = new Set<string>();
  const original = file.original_filename || (asset && asset.original_filename) || null;
  addIfSignificant(filenames, normalizeFilename(original));

  return {
    assetId: asset && asset.id,
    projectId: (asset && (asset.project_id || asset.projectId)) || projectId || null,
    name: (asset && asset.name) || '',
    titles,
    filenames,
    durationSec: toPositiveNumber(file.duration_seconds),
    width: toPositiveNumber(file.width),
    height: toPositiveNumber(file.height)
  };
}

function intersects(left: Set<string>, right: Set<string>): boolean {
  for (const value of left) {
    if (right.has(value)) return true;
  }
  return false;
}

function durationsMatch(a: number, b: number): boolean {
  const tolerance = Math.max(DURATION_TOLERANCE_SEC, Math.max(a, b) * DURATION_TOLERANCE_RATIO);
  return Math.abs(a - b) <= tolerance;
}

/**
 * Regla 1 aislada: ¿hay alguna coincidencia de texto?
 *
 * Se cruzan titulos con nombres de archivo en las cuatro combinaciones porque
 * el asset pudo renombrarse en la web despues de subirse, y entonces la unica
 * pista que queda es su `original_filename`.
 */
function textMatches(local: LocalFingerprint, remote: RemoteFingerprint): boolean {
  return intersects(local.titles, remote.titles)
    || intersects(local.filenames, remote.filenames)
    || intersects(local.titles, remote.filenames)
    || intersects(local.filenames, remote.titles);
}

/**
 * Compara un video local con un asset remoto.
 *
 * @returns {{matched: boolean, reasons: string[], veto: string|null}}
 * `veto` explica el rechazo; sirve para diagnosticar, no para decidir.
 */
function compare(local: LocalFingerprint, remote: RemoteFingerprint): { matched: boolean; reasons: string[]; veto: string | null } {
  if (!textMatches(local, remote)) {
    return { matched: false, reasons: [], veto: null };
  }

  const reasons = ['texto'];

  const durationComparable = local.durationSec !== null && remote.durationSec !== null;
  const sizeComparable = local.width !== null && local.height !== null
    && remote.width !== null && remote.height !== null;
  const sizeEqual = sizeComparable
    && local.width === remote.width && local.height === remote.height;

  // Regla 3: veto. La duracion es el dato mas fiable y manda cuando esta.
  if (durationComparable && !durationsMatch(local.durationSec!, remote.durationSec!)) {
    return { matched: false, reasons, veto: 'duracion distinta' };
  }

  // La resolucion solo veta si no hay duracion que comparar: un registro
  // recuperado desde disco toma la resolucion de la rendition mas alta, que
  // puede ser menor que la del archivo original y daria un veto injusto.
  if (!durationComparable && sizeComparable && !sizeEqual) {
    return { matched: false, reasons, veto: 'resolucion distinta' };
  }

  if (durationComparable) reasons.push('duracion');
  if (sizeEqual) reasons.push('resolucion');

  // Regla 2: el texto solo no alcanza nunca. Hace falta que algo tecnico lo
  // confirme, y si no hay nada tecnico comparable se deja sin vincular.
  if (reasons.length < 2) {
    return { matched: false, reasons, veto: 'sin datos tecnicos que confirmen' };
  }

  return { matched: true, reasons, veto: null };
}

/**
 * Regla 4: empareja el conjunto respetando la unicidad en ambos sentidos.
 *
 * @param {Array} locals   huellas locales de videos sin publicar
 * @param {Array} remotes  huellas remotas de assets no reservados
 * @returns {{links: Array, ambiguous: Array, unmatched: Array}}
 */
function matchAll(locals: LocalFingerprint[], remotes: RemoteFingerprint[]) {
  const chosen = new Map<VideoId, { remote: RemoteFingerprint; reasons: string[] }>();
  const ambiguous: Array<{ videoId: VideoId; title?: string; reason: string; candidates: string[] }> = [];
  const unmatched: Array<{ videoId: VideoId; title: string }> = [];

  for (const local of locals) {
    const hits: Array<{ remote: RemoteFingerprint; reasons: string[] }> = [];
    for (const remote of remotes) {
      const verdict = compare(local, remote);
      if (verdict.matched) hits.push({ remote, reasons: verdict.reasons });
    }

    if (hits.length === 0) {
      unmatched.push({ videoId: local.videoId, title: local.title });
      continue;
    }

    // 4a: varios assets posibles para el mismo video local. Quedarse con "el
    // que mas puntos saco" seria inventar una certeza que no existe.
    if (hits.length > 1) {
      ambiguous.push({
        videoId: local.videoId,
        title: local.title,
        reason: 'varios videos remotos coinciden',
        candidates: hits.map((hit) => hit.remote.assetId)
      });
      continue;
    }

    chosen.set(local.videoId, hits[0]!);
  }

  // 4b: el mismo asset reclamado por dos videos locales. Pasa con dos
  // conversiones del mismo archivo: no hay forma de saber cual se publico.
  const claims = new Map<string, VideoId[]>();
  for (const [videoId, hit] of chosen) {
    if (!claims.has(hit.remote.assetId)) claims.set(hit.remote.assetId, []);
    claims.get(hit.remote.assetId)!.push(videoId);
  }

  const links: Array<{ videoId: VideoId; assetId: string; projectId: string | null; name: string; reasons: string[] }> = [];
  for (const [assetId, videoIds] of claims) {
    if (videoIds.length > 1) {
      for (const videoId of videoIds) {
        ambiguous.push({
          videoId,
          reason: 'el mismo video remoto coincide con varias conversiones',
          candidates: [assetId]
        });
      }
      continue;
    }

    const videoId = videoIds[0]!;
    const hit = chosen.get(videoId)!;
    links.push({
      videoId,
      assetId,
      projectId: hit.remote.projectId,
      name: hit.remote.name,
      reasons: hit.reasons
    });
  }

  return { links, ambiguous, unmatched };
}

/** Aplana el arbol de carpetas de un proyecto a una lista de ids. */
function flattenFolderIds(nodes: FolderSummary[], out: string[] = []): string[] {
  for (const node of nodes || []) {
    if (node && node.id) out.push(node.id);
    if (node && Array.isArray(node.children)) flattenFolderIds(node.children, out);
  }
  return out;
}

/**
 * Un video local es candidato a reparacion si termino de convertirse y no
 * tiene un vinculo remoto vivo.
 *
 * El estado `error` entra a proposito: el caso tipico es justamente que la
 * subida fallara al registrar el resultado pero el asset si quedara creado.
 * Los estados en curso quedan fuera: los esta manejando el uploader ahora
 * mismo y pisarlos seria una carrera.
 */
function isRepairCandidate(video: VideoDto): boolean {
  if (!video || video.status !== 'done') return false;
  if (video.uploadStatus === 'done') return false;
  if (video.uploadStatus === 'queued' || video.uploadStatus === 'uploading') return false;
  return !video.uploadAssetId;
}

/**
 * Lee todo el catalogo remoto visible para el usuario.
 *
 * Si algo falla o se pasa de los topes devuelve `{ complete: false }`. El
 * llamador no debe emparejar con una vista parcial: la unicidad, que es la
 * garantia central, deja de valer si falta la mitad del catalogo.
 */
interface ReconcileApi {
  listProjects(): Promise<ProjectSummary[]>;
  folderTree(projectId: string): Promise<FolderSummary[]>;
  listAssets(projectId: string, folderId: string): Promise<AssetSummary[]>;
  getAsset(assetId: string): Promise<AssetSummary | null>;
}

async function collectRemoteAssets(api: ReconcileApi): Promise<
  | { complete: true; assets: Array<{ asset: AssetSummary; projectId: string }> }
  | { complete: false; reason: string }
> {
  let projects: ProjectSummary[];
  try {
    projects = await api.listProjects();
  } catch (error) {
    return { complete: false, reason: errorMessage(error) };
  }

  if (!Array.isArray(projects)) return { complete: false, reason: 'respuesta inesperada' };
  if (projects.length > MAX_PROJECTS) {
    return { complete: false, reason: 'demasiados proyectos para revisar' };
  }

  const assets: Array<{ asset: AssetSummary; projectId: string }> = [];

  for (const project of projects) {
    if (!project || !project.id) continue;

    let folderIds;
    try {
      folderIds = flattenFolderIds(await api.folderTree(project.id));
    } catch (error) {
      return { complete: false, reason: errorMessage(error) };
    }

    if (folderIds.length > MAX_FOLDERS_PER_PROJECT) {
      return { complete: false, reason: 'demasiadas carpetas para revisar' };
    }

    for (const folderId of ['root', ...folderIds]) {
      let rows;
      try {
        rows = await api.listAssets(project.id, folderId);
      } catch (error) {
        return { complete: false, reason: errorMessage(error) };
      }

      for (const row of rows || []) {
        if (!row || !row.id) continue;
        if (row.asset_type && row.asset_type !== 'video') continue;
        if (row.deleted_at) continue;
        assets.push({ asset: row, projectId: project.id });
      }

      if (assets.length > MAX_REMOTE_ASSETS) {
        return { complete: false, reason: 'demasiados videos remotos para revisar' };
      }
    }
  }

  return { complete: true, assets };
}

/**
 * Completa los datos tecnicos de las huellas que los necesitan.
 *
 * El listado de carpeta trae nombre y poco mas. Pedir el detalle de todo el
 * catalogo seria una peticion por video; en cambio solo se pide el de los
 * assets que YA coincidieron por texto con alguna conversion, que son un
 * puñado. Un fallo puntual no aborta: esa huella se queda sin datos tecnicos
 * y la regla 2 la descartara sola, que es justo lo conservador.
 */
async function hydrate(api: ReconcileApi, remotes: RemoteFingerprint[], locals: LocalFingerprint[]): Promise<RemoteFingerprint[]> {
  const needed = remotes.filter((remote) => (
    remote.durationSec === null
    && (remote.width === null || remote.height === null)
    && locals.some((local) => textMatches(local, remote))
  ));

  if (needed.length === 0 || needed.length > MAX_HYDRATIONS) return remotes;

  const byId = new Map(remotes.map((remote) => [remote.assetId, remote]));

  for (const remote of needed) {
    let detail;
    try {
      detail = await api.getAsset(remote.assetId);
    } catch {
      continue;
    }
    if (!detail) continue;
    byId.set(remote.assetId, remoteFingerprint(detail, remote.projectId));
  }

  return remotes.map((remote) => byId.get(remote.assetId) || remote);
}

/**
 * Reconciliacion completa: lee, empareja y persiste.
 *
 * Las dependencias se inyectan para poder probar la orquestacion sin Electron
 * ni red; en produccion se resuelven solas.
 *
 * No se escribe nada hasta que la lectura remota termino entera y bien: si la
 * red falla a mitad de camino la base queda exactamente como estaba.
 */
interface ReconcileDependencies {
  api?: ReconcileApi;
  videosRepo?: { listVideos(options: { limit: number }): VideoDto[] };
  uploadsRepo?: { linkExistingRemote(videoId: VideoId, data: { assetId: string; projectId: string | null; remoteUrl: string | null }): 'linked' | 'preserved' };
  webUrl?: string;
}

async function reconcile(deps: ReconcileDependencies = {}) {
  const api = (deps.api || require('./api')) as ReconcileApi;
  const videosRepo = (deps.videosRepo || require('../../core/db/videos.repo')) as NonNullable<ReconcileDependencies['videosRepo']>;
  const uploadsRepo = (deps.uploadsRepo || require('../../core/db/uploads.repo')) as NonNullable<ReconcileDependencies['uploadsRepo']>;
  const configured = require('../../core/server-config').get();
  const sessionBase = String(require('./session').get()?.baseUrl || '').replace(/\/+$/, '');
  const webUrl = deps.webUrl || (configured && sessionBase === configured.apiUrl ? configured.webUrl : null);

  const base = {
    checked: 0,
    linked: 0,
    ambiguous: 0,
    unmatched: 0,
    remote: 0,
    complete: true,
    links: [],
    reason: null
  };

  const videos = videosRepo.listVideos({ limit: 5000 });
  const candidates = videos.filter(isRepairCandidate);

  // Reservados: assets que ya pertenecen a otra conversion. Sin esto, dos
  // conversiones del mismo archivo terminarian apuntando al mismo asset.
  const taken = new Set(
    videos.map((video) => video.uploadAssetId).filter(Boolean)
  );

  if (candidates.length === 0) return { ...base };

  const remote = await collectRemoteAssets(api);
  if (!remote.complete) {
    // Sin vista completa no se toca nada: el estado previo se conserva tal cual.
    return { ...base, checked: candidates.length, complete: false, reason: remote.reason };
  }

  const locals = candidates.map(localFingerprint);
  const remotes = await hydrate(
    api,
    remote.assets
      .filter((entry) => !taken.has(entry.asset.id))
      .map((entry) => remoteFingerprint(entry.asset, entry.projectId)),
    locals
  );

  const result = matchAll(locals, remotes);

  let linked = 0;
  const applied: Array<{ videoId: VideoId; assetId: string; projectId: string | null; name: string; reasons: string[]; remoteUrl: string | null }> = [];
  for (const link of result.links) {
    const remoteUrl = link.projectId && webUrl
      ? `${webUrl}/projects/${link.projectId}/assets/${link.assetId}`
      : null;

    // El repositorio se niega a pisar un vinculo ya terminado: si entre la
    // lectura y la escritura el usuario publico ese video de verdad, gana lo
    // real y esta conjetura se descarta.
    const outcome = uploadsRepo.linkExistingRemote(link.videoId, {
      assetId: link.assetId,
      projectId: link.projectId,
      remoteUrl
    });

    if (outcome !== 'linked') continue;
    linked += 1;
    applied.push({ ...link, remoteUrl });
  }

  return {
    checked: candidates.length,
    linked,
    ambiguous: result.ambiguous.length,
    unmatched: result.unmatched.length,
    remote: remotes.length,
    complete: true,
    links: applied,
    reason: null
  };
}

module.exports = {
  DURATION_TOLERANCE_SEC,
  DURATION_TOLERANCE_RATIO,
  MIN_SIGNIFICANT_LENGTH,
  MAX_PROJECTS,
  MAX_FOLDERS_PER_PROJECT,
  MAX_REMOTE_ASSETS,
  MAX_HYDRATIONS,
  normalizeText,
  normalizeFilename,
  baseName,
  localFingerprint,
  remoteFingerprint,
  textMatches,
  compare,
  matchAll,
  flattenFolderIds,
  isRepairCandidate,
  collectRemoteAssets,
  hydrate,
  reconcile
};
