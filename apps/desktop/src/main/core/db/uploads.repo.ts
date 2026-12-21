'use strict';

const { getDb } = require('./index');
const { UPLOAD_STATUS } = require('./schema');
import type Database from 'better-sqlite3';
import type { AssetId, FolderId, ProjectId, UploadRow, UploadStatus, VersionId, VideoId } from '../../../shared/contracts/index.js';

/**
 * Acceso al historial de publicaciones. Cada intento obtiene una fila propia:
 * publicar dos veces la misma conversión debe conservar dos assets y enlaces.
 */

interface UploadDbRow {
  id: number;
  video_id: VideoId;
  provider: string;
  status: UploadStatus;
  progress: number;
  attempts: number;
  error: string | null;
  asset_id?: AssetId | null;
  version_id?: VersionId | null;
  project_id?: ProjectId | null;
  folder_id?: FolderId | null;
  s3_prefix?: string | null;
  remote_url?: string | null;
  total_files?: number | null;
  total_bytes?: number | null;
  finished_at?: string | null;
  updated_at: string;
}

interface UploadCompletion {
  assetId?: AssetId | null;
  versionId?: VersionId | null;
  s3Prefix?: string | null;
  remoteUrl?: string | null;
  totalFiles?: number | null;
  totalBytes?: number | null;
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

function resetCache() {
  cache.clear();
}

/**
 * Deja una fila lista para empezar.
 *
 * Reutiliza el intento en curso del mismo destino si todavia no termino: una
 * subida pausada y reanudada es EL MISMO intento, y abrirle fila nueva cada vez
 * llenaba el historial de entradas a medias del mismo video. Un intento ya
 * cerrado (hecho, fallado o cancelado) nunca se reutiliza: publicar dos veces
 * a proposito debe seguir conservando dos filas con sus dos enlaces.
 */
function markQueued(videoId: VideoId, projectId?: ProjectId | null, folderId?: FolderId | null): number {
  const reusable = stmt(`
    SELECT id FROM publications
     WHERE video_id = @videoId AND provider = 'freeframe'
       AND status IN (@queued, @uploading)
       AND IFNULL(project_id, '') = IFNULL(@projectId, '')
       AND IFNULL(folder_id, '') = IFNULL(@folderId, '')
     ORDER BY id DESC LIMIT 1
  `).get({
    videoId,
    projectId: projectId ?? null,
    folderId: folderId ?? null,
    queued: UPLOAD_STATUS.QUEUED,
    uploading: UPLOAD_STATUS.UPLOADING
  }) as { id: number } | undefined;
  if (reusable) {
    stmt(`
      UPDATE publications SET status = @status, progress = 0, error = NULL,
        updated_at = datetime('now') WHERE id = @publicationId
    `).run({ publicationId: reusable.id, status: UPLOAD_STATUS.QUEUED });
    return Number(reusable.id);
  }
  const result = stmt(`
    INSERT INTO publications (video_id, provider, status, project_id, folder_id, progress, error)
    VALUES (@videoId, 'freeframe', @status, @projectId, @folderId, 0, NULL)
  `).run({
    videoId,
    projectId: projectId ?? null,
    folderId: folderId ?? null,
    status: UPLOAD_STATUS.QUEUED
  });
  return Number(result.lastInsertRowid);
}

/** Pasa a "subiendo" y guarda el avance. */
function markUploading(publicationId: number, progress?: number | null): void {
  stmt(`
    UPDATE publications SET
      status     = @status,
      progress   = @progress,
      updated_at = datetime('now')
    WHERE id = @publicationId
  `).run({
    publicationId,
    status: UPLOAD_STATUS.UPLOADING,
    progress: progress ?? 0
  });
}

/** Guarda el resultado exitoso con los identificadores remotos. */
function markDone(publicationId: number, result: UploadCompletion): void {
  stmt(`
    UPDATE publications SET
      status      = @status,
      progress    = 100,
      error       = NULL,
      asset_id    = @assetId,
      version_id  = @versionId,
      s3_prefix   = @s3Prefix,
      remote_id   = @assetId,
      remote_url  = @remoteUrl,
      total_files = @totalFiles,
      total_bytes = @totalBytes,
      finished_at = datetime('now'),
      updated_at  = datetime('now')
    WHERE id = @publicationId
  `).run({
    publicationId,
    status: UPLOAD_STATUS.DONE,
    assetId: result.assetId ?? null,
    versionId: result.versionId ?? null,
    s3Prefix: result.s3Prefix ?? null,
    remoteUrl: result.remoteUrl ?? null,
    totalFiles: result.totalFiles ?? null,
    totalBytes: result.totalBytes ?? null
  });
}

/**
 * Vincula un video local con un asset que YA existe en FreeFrame.
 *
 * Es distinto de `markDone` y por eso vive aparte: `markDone` cierra una
 * subida que acaba de ocurrir en esta maquina y sabe cuantos archivos y bytes
 * se mandaron. Aca no se subio nada: solo se repara un vinculo que se habia
 * perdido, y los contadores de transferencia deben quedar en NULL en vez de
 * inventar un cero que despues se leeria como "se subio un archivo vacio".
 *
 * Tres garantias, en orden de importancia:
 *
 *   1. Nunca pisa un vinculo terminado. Tanto el UPDATE como la rama de
 *      conflicto excluyen `status='done'`, asi que si el video ya estaba
 *      publicado de verdad esa fila gana. Es la diferencia entre reparar y
 *      corromper: la reconciliacion es una conjetura, un `done` es un hecho.
 *   2. Nunca vincula un video inexistente. Se comprueba antes de escribir, en
 *      vez de dejar que reviente la clave foranea.
 *   3. Es idempotente. Correrla dos veces con el mismo asset deja lo mismo, y
 *      la segunda ya devuelve `preserved`.
 *
 * @returns {'linked'|'preserved'} `preserved` si habia un vinculo terminado
 *          que se respeto, o si el video no existe.
 */
function linkExistingRemote(videoId: VideoId, { assetId, projectId, remoteUrl }: {
  assetId: AssetId;
  projectId?: ProjectId | null;
  remoteUrl?: string | null;
}): 'linked' | 'preserved' {
  if (!videoId || !assetId) return 'preserved';

  const params = {
    videoId,
    status: UPLOAD_STATUS.DONE,
    assetId: String(assetId),
    projectId: projectId ?? null,
    remoteUrl: remoteUrl ?? null
  };

  const run = getDb().transaction(() => {
    const video = stmt('SELECT id FROM videos WHERE id = ?').get(videoId);
    if (!video) return 'preserved';

    const completed = stmt(`SELECT id FROM publications
      WHERE video_id = ? AND provider = 'freeframe' AND status = ? LIMIT 1`)
      .get(videoId, UPLOAD_STATUS.DONE);
    if (completed) return 'preserved';

    const repairable = stmt(`SELECT id FROM publications
      WHERE video_id = ? AND provider = 'freeframe' ORDER BY id DESC LIMIT 1`)
      .get(videoId) as { id: number } | undefined;
    if (repairable) {
      stmt(`UPDATE publications SET
        status = @status, progress = 100, error = NULL,
        asset_id = @assetId, remote_id = @assetId,
        project_id = @projectId, remote_url = @remoteUrl,
        finished_at = datetime('now'), updated_at = datetime('now')
        WHERE id = @id`).run({ ...params, id: repairable.id });
      return 'linked';
    }

    const info = stmt(`
      INSERT INTO publications (
        video_id, provider, status, progress, error,
        asset_id, remote_id, project_id, remote_url, finished_at, updated_at
      ) VALUES (
        @videoId, 'freeframe', @status, 100, NULL,
        @assetId, @assetId, @projectId, @remoteUrl, datetime('now'), datetime('now')
      )
    `).run(params);

    return info.changes > 0 ? 'linked' : 'preserved';
  });

  return run();
}

/** Registra el fallo conservando el mensaje para mostrarlo en la UI. */
function markError(publicationId: number, message?: string | null): void {
  stmt(`
    UPDATE publications SET
      status     = @status,
      error      = @error,
      updated_at = datetime('now')
    WHERE id = @publicationId
  `).run({
    publicationId,
    status: UPLOAD_STATUS.ERROR,
    error: message ?? null
  });
}

/** Vuelve al estado inicial, para reintentar desde cero. */
function reset(videoId: VideoId): void {
  stmt(`
    UPDATE publications SET
      status     = @status,
      progress   = 0,
      error      = NULL,
      updated_at = datetime('now')
    WHERE id = (SELECT id FROM publications WHERE video_id = @videoId AND provider = 'freeframe' ORDER BY id DESC LIMIT 1)
  `).run({ videoId, status: UPLOAD_STATUS.NOT_UPLOADED });
}

/** Fila de subida de un video, o null. */
function getByVideo(videoId: VideoId): UploadRow | null {
  const row = stmt(`
    SELECT * FROM publications WHERE video_id = ? AND provider = 'freeframe' ORDER BY id DESC LIMIT 1
  `).get(videoId);

  return row ? toDto(row as UploadDbRow) : null;
}

function listByVideo(videoId: VideoId): UploadRow[] {
  return (stmt(`SELECT * FROM publications
    WHERE video_id = ? AND provider = 'freeframe' ORDER BY id DESC`).all(videoId) as UploadDbRow[])
    .map(toDto);
}

/**
 * Deja en "error" cualquier subida que haya quedado a medias.
 *
 * Se llama al arrancar: si la app se cerro durante una subida, esas filas
 * quedaron en `uploading` y sin este barrido mostrarian un progreso eterno.
 */
function recoverStale(): number {
  const info = stmt(`
    UPDATE publications SET
      status     = @errorStatus,
      error      = 'La subida se interrumpio al cerrar la aplicacion.',
      updated_at = datetime('now')
    WHERE provider = 'freeframe' AND status IN (@queued, @uploading)
  `).run({
    errorStatus: UPLOAD_STATUS.ERROR,
    queued: UPLOAD_STATUS.QUEUED,
    uploading: UPLOAD_STATUS.UPLOADING
  });

  return info.changes;
}

function toDto(row: UploadDbRow): UploadRow {
  return {
    id: row.id,
    videoId: row.video_id,
    provider: row.provider,
    status: row.status,
    progress: row.progress,
    attempts: row.attempts,
    error: row.error,
    assetId: row.asset_id ?? null,
    versionId: row.version_id ?? null,
    projectId: row.project_id ?? null,
    folderId: row.folder_id ?? null,
    s3Prefix: row.s3_prefix ?? null,
    remoteUrl: row.remote_url ?? null,
    totalFiles: row.total_files ?? null,
    totalBytes: row.total_bytes ?? null,
    finishedAt: row.finished_at ?? null,
    updatedAt: row.updated_at
  };
}

module.exports = {
  markQueued,
  markUploading,
  markDone,
  linkExistingRemote,
  markError,
  reset,
  getByVideo,
  listByVideo,
  recoverStale,
  resetCache
};
