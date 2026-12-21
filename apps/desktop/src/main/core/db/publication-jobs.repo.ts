'use strict';

const { getDb } = require('./index');
import type Database from 'better-sqlite3';
import type {
  PublicationJobInput,
  PublicationJobSnapshot,
  PublicationPhase,
  UploadResult
} from '../../../shared/contracts/index.js';

interface JobRow {
  id: string;
  label: string;
  file_path: string | null;
  video_id: number | null;
  project_id: string | null;
  folder_id: string | null;
  title: string | null;
  asset_id: string | null;
  version_id: string | null;
  phase: PublicationPhase;
  paused_from: 'queued' | 'uploading' | null;
  percent: number | null;
  eta_sec: number | null;
  error: string | null;
  result_json: string | null;
  created_at: string;
  updated_at: string;
}

const cache = new Map<string, Database.Statement>();
function stmt(sql: string): Database.Statement {
  let prepared = cache.get(sql);
  if (!prepared) {
    prepared = getDb().prepare(sql);
    cache.set(sql, prepared!);
  }
  return prepared!;
}

function toDto(row: JobRow): PublicationJobSnapshot {
  let upload: UploadResult | null = null;
  if (row.result_json) {
    try { upload = JSON.parse(row.result_json) as UploadResult; } catch { upload = null; }
  }
  const result: PublicationJobSnapshot = {
    id: row.id,
    label: row.label,
    phase: row.phase,
    filePath: row.file_path,
    videoId: row.video_id,
    options: {
      projectId: row.project_id,
      folderId: row.folder_id,
      ...(row.title ? { title: row.title } : {}),
      ...(row.asset_id ? { assetId: row.asset_id } : {})
    },
    percent: row.percent,
    etaSec: row.eta_sec,
    error: row.error,
    upload,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
  if (row.paused_from) result.pausedFrom = row.paused_from;
  if (row.version_id) result.versionId = row.version_id;
  return result;
}

function insertMany(items: PublicationJobInput[]): PublicationJobSnapshot[] {
  const database = getDb();
  const next = Number(database.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS value FROM publication_jobs').get()?.value || 1);
  const insert = database.prepare(`INSERT INTO publication_jobs
    (id, label, file_path, video_id, project_id, folder_id, title, asset_id, phase, position)
    VALUES (@id, @label, @filePath, @videoId, @projectId, @folderId, @title, @assetId, 'queued', @position)`);
  database.transaction(() => items.forEach((item, index) => insert.run({
    id: item.id,
    label: item.label,
    filePath: item.filePath ?? null,
    videoId: item.videoId ?? null,
    projectId: item.options.projectId ?? null,
    folderId: item.options.folderId ?? null,
    title: item.options.title ?? null,
    assetId: item.options.assetId ?? null,
    position: next + index
  })))();
  return items.map((item) => get(item.id)!).filter(Boolean);
}

function list(): PublicationJobSnapshot[] {
  return (stmt(`SELECT * FROM publication_jobs ORDER BY position ASC`).all() as JobRow[]).map(toDto);
}

function get(id: string): PublicationJobSnapshot | null {
  const row = stmt('SELECT * FROM publication_jobs WHERE id = ?').get(id) as JobRow | undefined;
  return row ? toDto(row) : null;
}

function nextQueued(): PublicationJobSnapshot | null {
  const row = stmt(`SELECT * FROM publication_jobs WHERE phase = 'queued' ORDER BY position ASC LIMIT 1`).get() as JobRow | undefined;
  return row ? toDto(row) : null;
}

function update(id: string, changes: {
  phase?: PublicationPhase;
  videoId?: number | null;
  percent?: number | null;
  etaSec?: number | null;
  error?: string | null;
  upload?: UploadResult | null;
  pausedFrom?: 'queued' | 'uploading' | null;
  assetId?: string | null;
  versionId?: string | null;
}): void {
  const current = get(id);
  if (!current) return;
  const phase = changes.phase ?? current.phase;
  const terminal = ['done', 'error', 'cancelled'].includes(phase);
  stmt(`UPDATE publication_jobs SET phase=@phase, paused_from=@pausedFrom, video_id=@videoId, percent=@percent,
    eta_sec=@etaSec, error=@error, result_json=@result, asset_id=@assetId, version_id=@versionId,
    updated_at=datetime('now'), finished_at=@finished WHERE id=@id`).run({
    id,
    phase,
    pausedFrom: changes.pausedFrom === undefined ? (current.pausedFrom ?? null) : changes.pausedFrom,
    videoId: changes.videoId === undefined ? current.videoId : changes.videoId,
    // El asset reservado se conserva entre intentos: es lo que evita que al
    // reanudar se cree un asset nuevo y el video acabe publicado dos veces.
    assetId: changes.assetId === undefined ? (current.options.assetId ?? null) : changes.assetId,
    // La version abierta tambien se conserva: es lo que permite que el
    // reintento retome la subida en vez de empezar un prefijo nuevo.
    versionId: changes.versionId === undefined ? (current.versionId ?? null) : changes.versionId,
    percent: changes.percent === undefined ? current.percent : changes.percent,
    etaSec: changes.etaSec === undefined ? current.etaSec : changes.etaSec,
    error: changes.error === undefined ? current.error : changes.error,
    result: changes.upload === undefined ? (current.upload ? JSON.stringify(current.upload) : null)
      : (changes.upload ? JSON.stringify(changes.upload) : null),
    finished: terminal ? new Date().toISOString() : null
  });
}

/**
 * Pausa todo lo que quedo a medias al cerrarse la aplicacion.
 *
 * La fase de origen se conserva: un trabajo que ya tenia su video convertido
 * vuelve como 'uploading' para que al reanudar siga subiendo en vez de
 * reconvertir desde cero. Antes todo se degradaba a 'queued' y la reanudacion
 * rehacia la conversion, que fallaba si el archivo de origen ya no estaba.
 */
function recoverInterrupted(): number {
  const database = getDb();
  const pauseRecoverable = database.prepare(`UPDATE publication_jobs
    SET phase='paused',
        paused_from=CASE WHEN video_id IS NOT NULL THEN 'uploading' ELSE 'queued' END,
        percent=NULL, eta_sec=NULL, error='Pausado al cerrar la aplicación.',
        updated_at=datetime('now'), finished_at=NULL
    WHERE phase IN ('queued','converting','uploading')
      OR (phase='paused' AND paused_from='uploading')`);
  return database.transaction(() => pauseRecoverable.run().changes)();
}

/**
 * Reanuda todo lo pausado.
 *
 * Los que esperaban convertir vuelven a 'queued'; los que ya tenian video
 * convertido vuelven a 'queued' tambien, pero conservan su `video_id`, asi
 * que el bucle de la cola los manda directo a subir sin reconvertir.
 */
function resumeAll(): number {
  return stmt(`UPDATE publication_jobs SET phase='queued', paused_from=NULL, eta_sec=NULL,
    error=NULL, updated_at=datetime('now'), finished_at=NULL
    WHERE phase='paused' AND paused_from IN ('queued','uploading')`).run().changes;
}

function prepareForShutdown(): number {
  return recoverInterrupted();
}

function clearTerminal(): number {
  return stmt(`DELETE FROM publication_jobs WHERE phase IN ('done','error','cancelled')`).run().changes;
}

module.exports = {
  insertMany, list, get, nextQueued, update, recoverInterrupted, resumeAll, prepareForShutdown, clearTerminal
};
