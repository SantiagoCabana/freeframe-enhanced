'use strict';

const { getDb } = require('./index');
const { VIDEO_STATUS, UPLOAD_STATUS } = require('./schema');
const uploadsRepo = require('./uploads.repo');
import type Database from 'better-sqlite3';
import type {
  ConversionRendition,
  LibraryListOptions,
  LibraryStats,
  RenditionDto,
  UploadStatus,
  VideoDto,
  VideoId,
  VideoStatus
} from '../../../shared/contracts/index.js';

/**
 * Acceso a la tabla `videos` y sus relaciones.
 * Las sentencias se preparan una sola vez y se cachean por texto de SQL:
 * `better-sqlite3` es sincrono y preparar en cada llamada es puro desperdicio.
 */

interface CreateVideoData {
  slug: string;
  title: string;
  sourcePath: string;
  outputDir: string;
  sourceSize?: number | null;
  durationSec?: number | null;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  videoCodec?: string | null;
  audioCodec?: string | null;
  gopSeconds?: number | null;
  status?: VideoStatus;
  contentHash?: string | null;
}

interface RecoverRendition {
  name: string;
  width: number;
  height: number;
  playlistPath: string;
  sizeBytes: number;
}

interface RecoverVideoData extends CreateVideoData {
  masterPlaylist: string;
  sizeBytes?: number | null;
  renditions?: RecoverRendition[];
}

interface CompleteVideoResult {
  masterPlaylist?: string | null;
  sizeBytes?: number | null;
  usedCopy?: boolean;
  renditions?: ConversionRendition[];
}

interface VideoDbRow {
  id: VideoId;
  slug: string;
  title: string;
  source_path: string;
  duration_sec: number | null;
  width: number | null;
  height: number | null;
  output_dir: string | null;
  master_playlist: string | null;
  output_size: number | null;
  used_copy: number;
  status: VideoStatus;
  error: string | null;
  created_at: string;
  finished_at: string | null;
  upload_status?: UploadStatus | null;
  remote_url?: string | null;
  upload_progress?: number | null;
  upload_error?: string | null;
  upload_asset_id?: string | null;
  upload_project_id?: string | null;
  upload_folder_id?: string | null;
  content_hash?: string | null;
}

interface RenditionDbRow {
  video_id?: VideoId;
  name: string;
  width: number;
  height: number;
  video_kbps: number | null;
  size_bytes: number | null;
}

const cache = new Map<string, Database.Statement>();

function stmt(sql: string): Database.Statement {
  let prepared = cache.get(sql);
  if (!prepared) {
    const created = getDb().prepare(sql);
    cache.set(sql, created);
    prepared = created;
  }
  return prepared!;
}

/** Limpia el cache de sentencias (necesario si se reabre la base). */
function resetCache() {
  cache.clear();
}

/** Crea el registro al empezar la conversion. Devuelve el id. */
function createVideo(data: CreateVideoData): VideoId {
  const info = stmt(`
    INSERT INTO videos (
      slug, title, source_path, source_size, duration_sec, width, height,
      fps, video_codec, audio_codec, gop_seconds, output_dir, status, content_hash
    ) VALUES (
      @slug, @title, @sourcePath, @sourceSize, @durationSec, @width, @height,
      @fps, @videoCodec, @audioCodec, @gopSeconds, @outputDir, @status, @contentHash
    )
  `).run({
    slug: data.slug,
    title: data.title,
    sourcePath: data.sourcePath,
    sourceSize: data.sourceSize ?? null,
    durationSec: data.durationSec ?? null,
    width: data.width ?? null,
    height: data.height ?? null,
    fps: data.fps ?? null,
    videoCodec: data.videoCodec ?? null,
    audioCodec: data.audioCodec ?? null,
    gopSeconds: data.gopSeconds ?? null,
    outputDir: data.outputDir,
    status: data.status ?? VIDEO_STATUS.CONVERTING,
    contentHash: data.contentHash ?? null,
  });

  return Number(info.lastInsertRowid);
}

/**
 * Crea el registro de una conversion y evita que una colision historica de
 * slug deje el video fuera de Historial. La carpeta de salida sigue siendo la
 * identidad real; el slug solo necesita ser unico dentro de SQLite.
 */
function createVideoWithUniqueSlug(data: CreateVideoData): VideoId {
  let uniqueSlug = data.slug;
  let suffix = 2;
  while (stmt('SELECT id FROM videos WHERE slug = ? LIMIT 1').get(uniqueSlug)) {
    uniqueSlug = `${data.slug}-${suffix++}`;
  }
  return createVideo({ ...data, slug: uniqueSlug });
}

/** Busca un registro por su carpeta de salida. */
function getVideoByOutputDir(outputDir: string): { id: VideoId; slug: string; status: VideoStatus } | null {
  const row = stmt('SELECT id, slug, status FROM videos WHERE output_dir = ? ORDER BY id DESC LIMIT 1')
    .get(outputDir);
  return (row as { id: VideoId; slug: string; status: VideoStatus } | undefined) || null;
}

function findReusableByContentHash(contentHash: string): VideoDto[] {
  const rows = stmt(`SELECT id FROM videos
    WHERE content_hash = ? AND status = ? ORDER BY finished_at DESC, id DESC`)
    .all(contentHash, VIDEO_STATUS.DONE) as Array<{ id: VideoId }>;
  return rows.map((row) => getVideo(row.id)).filter((video): video is VideoDto => Boolean(video));
}

function listUnhashedCompletedBySource(sourcePath: string, sourceSize: number | null): VideoDto[] {
  const rows = stmt(`SELECT id FROM videos
    WHERE status = ? AND (content_hash IS NULL OR content_hash = '')
      AND source_path = ? AND (? IS NULL OR source_size IS NULL OR source_size = ?)
    ORDER BY finished_at DESC, id DESC`)
    .all(VIDEO_STATUS.DONE, sourcePath, sourceSize, sourceSize) as Array<{ id: VideoId }>;
  return rows.map((row) => getVideo(row.id)).filter((video): video is VideoDto => Boolean(video));
}

/**
 * Conversiones completas de un origen, con o sin hash.
 *
 * Sirve para reanudar una publicacion cuando el archivo de origen ya no esta
 * en disco: sin el no se puede hashear, pero la salida HLS puede seguir
 * entera y es lo unico que hace falta para subir.
 */
function listCompletedBySource(sourcePath: string): VideoDto[] {
  const rows = stmt(`SELECT id FROM videos
    WHERE status = ? AND source_path = ?
    ORDER BY finished_at DESC, id DESC`)
    .all(VIDEO_STATUS.DONE, sourcePath) as Array<{ id: VideoId }>;
  return rows.map((row) => getVideo(row.id)).filter((video): video is VideoDto => Boolean(video));
}

function setContentHash(videoId: VideoId, contentHash: string, sourceSize: number | null): void {
  stmt('UPDATE videos SET content_hash = ?, source_size = COALESCE(source_size, ?) WHERE id = ?')
    .run(contentHash, sourceSize, videoId);
}

function recoverInterruptedConversions(): number {
  const info = stmt(`UPDATE videos SET status = ?, error = ?, finished_at = datetime('now')
    WHERE status = ?`).run(VIDEO_STATUS.ERROR, 'Conversión interrumpida al cerrarse la aplicación.', VIDEO_STATUS.CONVERTING);
  return info.changes;
}

/**
 * Importa una conversion valida encontrada en disco o repara su registro.
 * La transaccion deja tambien sus renditions y la fila de subida preparadas.
 */
function recoverVideo(data: RecoverVideoData): { action: 'existing' | 'repaired' | 'imported'; videoId: VideoId } {
  const db = getDb();
  const run = db.transaction(() => {
    const existing = getVideoByOutputDir(data.outputDir);
    let videoId = existing && existing.id;

    if (!videoId) {
      videoId = createVideoWithUniqueSlug({
        ...data,
        sourcePath: data.sourcePath || data.masterPlaylist,
        status: VIDEO_STATUS.DONE
      });
    }

    if (existing && existing.status === VIDEO_STATUS.DONE) {
      return { action: 'existing', videoId };
    }

    stmt(`
      UPDATE videos SET
        title = @title, duration_sec = @durationSec, width = @width, height = @height,
        output_dir = @outputDir, master_playlist = @masterPlaylist,
        output_size = @outputSize, status = @status, error = NULL,
        finished_at = COALESCE(finished_at, datetime('now'))
      WHERE id = @id
    `).run({
      id: videoId,
      title: data.title,
      durationSec: data.durationSec ?? null,
      width: data.width ?? null,
      height: data.height ?? null,
      outputDir: data.outputDir,
      masterPlaylist: data.masterPlaylist,
      outputSize: data.sizeBytes ?? null,
      status: VIDEO_STATUS.DONE
    });

    stmt('DELETE FROM renditions WHERE video_id = ?').run(videoId);
    const insert = stmt(`
      INSERT INTO renditions
        (video_id, name, width, height, video_kbps, audio_kbps, playlist_path, size_bytes)
      VALUES (@videoId, @name, @width, @height, NULL, NULL, @playlistPath, @sizeBytes)
    `);
    for (const rendition of data.renditions || []) {
      insert.run({ videoId, ...rendition });
    }
    return { action: existing ? 'repaired' : 'imported', videoId };
  });
  return run();
}

/** Marca la conversion como terminada y guarda las renditions. */
function completeVideo(videoId: VideoId, result: CompleteVideoResult): void {
  const db = getDb();

  const run = db.transaction(() => {
    stmt(`
      UPDATE videos SET
        status          = @status,
        master_playlist = @masterPlaylist,
        output_size     = @outputSize,
        used_copy       = @usedCopy,
        error           = NULL,
        finished_at     = datetime('now')
      WHERE id = @id
    `).run({
      id: videoId,
      status: VIDEO_STATUS.DONE,
      masterPlaylist: result.masterPlaylist ?? null,
      outputSize: result.sizeBytes ?? null,
      usedCopy: result.usedCopy ? 1 : 0,
    });

    stmt('DELETE FROM renditions WHERE video_id = ?').run(videoId);

    const insert = stmt(`
      INSERT INTO renditions (
        video_id, name, width, height, video_kbps, audio_kbps, playlist_path, size_bytes
      ) VALUES (
        @videoId, @name, @width, @height, @videoKbps, @audioKbps, @playlistPath, @sizeBytes
      )
    `);

    for (const rendition of result.renditions ?? []) {
      insert.run({
        videoId,
        name: rendition.name,
        width: rendition.width,
        height: rendition.height,
        videoKbps: rendition.videoKbps ?? null,
        audioKbps: rendition.audioKbps ?? null,
        playlistPath: rendition.playlistPath ?? null,
        sizeBytes: rendition.sizeBytes ?? null,
      });
    }

  });

  run();
}

/** Marca el video como fallido o cancelado. */
function failVideo(videoId: VideoId, { status, error }: { status?: VideoStatus; error?: string | null }): void {
  stmt(`
    UPDATE videos SET
      status      = @status,
      error       = @error,
      finished_at = datetime('now')
    WHERE id = @id
  `).run({
    id: videoId,
    status: status ?? VIDEO_STATUS.ERROR,
    error: error ?? null,
  });
}

/** Listado para la biblioteca, con sus renditions y estado de subida. */
function listVideos({ limit = 200, offset = 0 }: LibraryListOptions = {}): VideoDto[] {
  const rows = stmt(`
    SELECT
      v.id, v.slug, v.title, v.source_path, v.duration_sec, v.width, v.height,
      v.output_dir, v.master_playlist, v.output_size, v.used_copy, v.status,
      v.error, v.created_at, v.finished_at,
      u.status AS upload_status, u.remote_url, u.progress AS upload_progress,
      u.error AS upload_error, u.asset_id AS upload_asset_id,
      u.project_id AS upload_project_id, u.folder_id AS upload_folder_id,
      v.content_hash
    FROM videos v
    LEFT JOIN publications u ON u.id = (
      SELECT p.id FROM publications p WHERE p.video_id = v.id AND p.provider = 'freeframe'
      ORDER BY p.id DESC LIMIT 1
    )
    ORDER BY v.created_at DESC, v.id DESC
    LIMIT ? OFFSET ?
  `).all(limit, offset);

  if (rows.length === 0) return [];

  const renditions = stmt(`
    SELECT video_id, name, width, height, video_kbps, size_bytes
    FROM renditions
    ORDER BY height DESC
  `).all();

  const byVideo = new Map<VideoId, RenditionDto[]>();
  for (const item of renditions as RenditionDbRow[]) {
    if (item.video_id === undefined) continue;
    if (!byVideo.has(item.video_id)) byVideo.set(item.video_id, []);
    byVideo.get(item.video_id)!.push({
      name: item.name,
      width: item.width,
      height: item.height,
      videoKbps: item.video_kbps ?? 0,
      sizeBytes: item.size_bytes ?? 0,
    });
  }

  return (rows as VideoDbRow[]).map((row) => toVideoDto(row, byVideo.get(row.id) ?? []));
}

/** Un video por id, o null. */
function getVideo(videoId: VideoId): VideoDto | null {
  const row = stmt(`
    SELECT
      v.*, u.status AS upload_status, u.remote_url, u.progress AS upload_progress,
      u.error AS upload_error, u.asset_id AS upload_asset_id,
      u.project_id AS upload_project_id, u.folder_id AS upload_folder_id
    FROM videos v
    LEFT JOIN publications u ON u.id = (
      SELECT p.id FROM publications p WHERE p.video_id = v.id AND p.provider = 'freeframe'
      ORDER BY p.id DESC LIMIT 1
    )
    WHERE v.id = ?
  `).get(videoId);

  if (!row) return null;

  const renditions = stmt(`
    SELECT name, width, height, video_kbps, size_bytes
    FROM renditions WHERE video_id = ? ORDER BY height DESC
  `).all(videoId);

  return toVideoDto(
    row as VideoDbRow,
    (renditions as RenditionDbRow[]).map((item) => ({
      name: item.name,
      width: item.width,
      height: item.height,
      videoKbps: item.video_kbps ?? 0,
      sizeBytes: item.size_bytes ?? 0,
    }))
  );
}

/** Borra el registro. Las renditions y uploads caen por ON DELETE CASCADE. */
function deleteVideo(videoId: VideoId): boolean {
  const info = stmt('DELETE FROM videos WHERE id = ?').run(videoId);
  return info.changes > 0;
}

/** Elimina solo conversiones canceladas, que no conservan una salida util. */
function deleteCancelledVideos(): number {
  return stmt("DELETE FROM videos WHERE status = 'cancelled'").run().changes;
}

/** Conteos para encabezados de la UI. */
function getStats(): LibraryStats {
  const row = stmt(`
    SELECT
      COUNT(*)                                             AS total,
      COALESCE(SUM(output_size), 0)                        AS totalSize,
      SUM(CASE WHEN status = 'done'  THEN 1 ELSE 0 END)    AS done,
      SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END)    AS failed
    FROM videos
  `).get();

  const stats = row as Partial<LibraryStats>;
  return {
    total: stats.total ?? 0,
    totalSize: stats.totalSize ?? 0,
    done: stats.done ?? 0,
    failed: stats.failed ?? 0,
  };
}

/** Fila de la tabla -> objeto camelCase para el renderer. */
function toVideoDto(row: VideoDbRow, renditions: RenditionDto[]): VideoDto {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    sourcePath: row.source_path,
    durationSec: row.duration_sec,
    width: row.width,
    height: row.height,
    outputDir: row.output_dir,
    masterPlaylist: row.master_playlist,
    sizeBytes: row.output_size ?? 0,
    usedCopy: row.used_copy === 1,
    status: row.status,
    error: row.error,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
    uploadStatus: row.upload_status ?? UPLOAD_STATUS.NOT_UPLOADED,
    remoteUrl: row.remote_url ?? null,
    uploadProgress: row.upload_progress ?? 0,
    uploadError: row.upload_error ?? null,
    uploadAssetId: row.upload_asset_id ?? null,
    uploadProjectId: row.upload_project_id ?? null,
    uploadFolderId: row.upload_folder_id ?? null,
    contentHash: row.content_hash ?? null,
    publications: uploadsRepo.listByVideo(row.id),
    renditions,
  };
}

module.exports = {
  createVideo,
  createVideoWithUniqueSlug,
  getVideoByOutputDir,
  findReusableByContentHash,
  listUnhashedCompletedBySource,
  listCompletedBySource,
  setContentHash,
  recoverInterruptedConversions,
  recoverVideo,
  completeVideo,
  failVideo,
  listVideos,
  getVideo,
  deleteVideo,
  deleteCancelledVideos,
  getStats,
  resetCache,
};
