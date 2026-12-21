'use strict';

const { getDb } = require('./index');
import type Database from 'better-sqlite3';
import type { UploadReportRecord } from '../../../shared/contracts/index.js';

interface ReportRow {
  job_id: string;
  video_id: number | null;
  label: string;
  title: string | null;
  source_path: string | null;
  convert_started_at: string | null;
  convert_ended_at: string | null;
  convert_reused: number;
  upload_started_at: string | null;
  upload_ended_at: string | null;
  attempts: number;
  outcome: string | null;
  error: string | null;
  backend_id: string | null;
  backend_label: string | null;
  profile: string | null;
  cpu_budget: number | null;
  accelerated: number | null;
  used_copy: number | null;
  total_files: number | null;
  total_bytes: number | null;
  written_at: string | null;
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

/** SQLite no tiene booleanos: guarda 0/1 y conserva el nulo como nulo. */
function toFlag(value: boolean | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  return value ? 1 : 0;
}

function fromFlag(value: number | null): boolean | null {
  if (value === null) return null;
  return value === 1;
}

function isOutcome(value: string | null): value is UploadReportRecord['outcome'] & string {
  return value === 'done' || value === 'error' || value === 'cancelled' || value === 'interrupted';
}

function toDto(row: ReportRow): UploadReportRecord {
  return {
    jobId: row.job_id,
    videoId: row.video_id,
    label: row.label,
    title: row.title,
    sourcePath: row.source_path,
    convertStartedAt: row.convert_started_at,
    convertEndedAt: row.convert_ended_at,
    convertReused: row.convert_reused === 1,
    uploadStartedAt: row.upload_started_at,
    uploadEndedAt: row.upload_ended_at,
    attempts: row.attempts,
    outcome: isOutcome(row.outcome) ? row.outcome : null,
    error: row.error,
    backendId: row.backend_id,
    backendLabel: row.backend_label,
    profile: row.profile,
    cpuBudget: row.cpu_budget,
    accelerated: fromFlag(row.accelerated),
    usedCopy: fromFlag(row.used_copy),
    totalFiles: row.total_files,
    totalBytes: row.total_bytes,
    writtenAt: row.written_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export interface UploadReportChanges {
  videoId?: number | null;
  label?: string;
  title?: string | null;
  sourcePath?: string | null;
  convertStartedAt?: string | null;
  convertEndedAt?: string | null;
  convertReused?: boolean;
  uploadStartedAt?: string | null;
  uploadEndedAt?: string | null;
  attempts?: number;
  outcome?: UploadReportRecord['outcome'];
  error?: string | null;
  backendId?: string | null;
  backendLabel?: string | null;
  profile?: string | null;
  cpuBudget?: number | null;
  accelerated?: boolean | null;
  usedCopy?: boolean | null;
  totalFiles?: number | null;
  totalBytes?: number | null;
  writtenAt?: string | null;
}

/**
 * Abre el renglon de un trabajo, o lo recupera si ya existia.
 *
 * Un reintento del mismo trabajo no crea un renglon nuevo: suma un intento al
 * que ya estaba. Asi el informe muestra un video por linea con su cuenta de
 * intentos, en vez de repetir el mismo titulo tres veces.
 */
function open(jobId: string, seed: { label: string; title?: string | null; sourcePath?: string | null; videoId?: number | null }): UploadReportRecord {
  const existing = get(jobId);
  if (existing) {
    update(jobId, { attempts: existing.attempts + 1, outcome: null, error: null, writtenAt: null });
    return get(jobId)!;
  }
  stmt(`INSERT INTO upload_reports (job_id, video_id, label, title, source_path)
    VALUES (@jobId, @videoId, @label, @title, @sourcePath)`).run({
    jobId,
    videoId: seed.videoId ?? null,
    label: seed.label,
    title: seed.title ?? null,
    sourcePath: seed.sourcePath ?? null
  });
  return get(jobId)!;
}

function get(jobId: string): UploadReportRecord | null {
  const row = stmt('SELECT * FROM upload_reports WHERE job_id = ?').get(jobId) as ReportRow | undefined;
  return row ? toDto(row) : null;
}

function update(jobId: string, changes: UploadReportChanges): UploadReportRecord | null {
  const current = get(jobId);
  if (!current) return null;
  stmt(`UPDATE upload_reports SET
      video_id=@videoId, label=@label, title=@title, source_path=@sourcePath,
      convert_started_at=@convertStartedAt, convert_ended_at=@convertEndedAt,
      convert_reused=@convertReused, upload_started_at=@uploadStartedAt,
      upload_ended_at=@uploadEndedAt, attempts=@attempts, outcome=@outcome, error=@error,
      backend_id=@backendId, backend_label=@backendLabel, profile=@profile,
      cpu_budget=@cpuBudget, accelerated=@accelerated, used_copy=@usedCopy,
      total_files=@totalFiles, total_bytes=@totalBytes, written_at=@writtenAt,
      updated_at=datetime('now')
    WHERE job_id=@jobId`).run({
    jobId,
    videoId: changes.videoId === undefined ? current.videoId : changes.videoId,
    label: changes.label === undefined ? current.label : changes.label,
    title: changes.title === undefined ? current.title : changes.title,
    sourcePath: changes.sourcePath === undefined ? current.sourcePath : changes.sourcePath,
    convertStartedAt: changes.convertStartedAt === undefined ? current.convertStartedAt : changes.convertStartedAt,
    convertEndedAt: changes.convertEndedAt === undefined ? current.convertEndedAt : changes.convertEndedAt,
    convertReused: toFlag(changes.convertReused === undefined ? current.convertReused : changes.convertReused) ?? 0,
    uploadStartedAt: changes.uploadStartedAt === undefined ? current.uploadStartedAt : changes.uploadStartedAt,
    uploadEndedAt: changes.uploadEndedAt === undefined ? current.uploadEndedAt : changes.uploadEndedAt,
    attempts: changes.attempts === undefined ? current.attempts : changes.attempts,
    outcome: changes.outcome === undefined ? current.outcome : changes.outcome,
    error: changes.error === undefined ? current.error : changes.error,
    backendId: changes.backendId === undefined ? current.backendId : changes.backendId,
    backendLabel: changes.backendLabel === undefined ? current.backendLabel : changes.backendLabel,
    profile: changes.profile === undefined ? current.profile : changes.profile,
    cpuBudget: changes.cpuBudget === undefined ? current.cpuBudget : changes.cpuBudget,
    accelerated: toFlag(changes.accelerated === undefined ? current.accelerated : changes.accelerated),
    usedCopy: toFlag(changes.usedCopy === undefined ? current.usedCopy : changes.usedCopy),
    totalFiles: changes.totalFiles === undefined ? current.totalFiles : changes.totalFiles,
    totalBytes: changes.totalBytes === undefined ? current.totalBytes : changes.totalBytes,
    writtenAt: changes.writtenAt === undefined ? current.writtenAt : changes.writtenAt
  });
  return get(jobId);
}

/**
 * Renglones que terminaron pero que todavia no llegaron al TXT.
 *
 * Al arrancar se vuelcan: si la aplicacion se cerro justo despues de sellar la
 * ultima marca pero antes de escribir el archivo, el renglon no se pierde.
 */
function listUnwritten(): UploadReportRecord[] {
  return (stmt(`SELECT * FROM upload_reports WHERE written_at IS NULL AND outcome IS NOT NULL
    ORDER BY created_at ASC`).all() as ReportRow[]).map(toDto);
}

/**
 * Cierra como interrumpido todo lo que quedo a medias al cerrarse la app.
 *
 * Sin esto, una conversion cortada a la mitad dejaria un renglon abierto para
 * siempre y nunca se publicaria en el informe.
 */
function closeInterrupted(): number {
  return stmt(`UPDATE upload_reports
    SET outcome='interrupted', error='La aplicación se cerró antes de terminar.',
        updated_at=datetime('now')
    WHERE outcome IS NULL`).run().changes;
}

/** Borra los renglones ya publicados en el TXT y mas viejos que `days` dias. */
function pruneWritten(days: number): number {
  return stmt(`DELETE FROM upload_reports
    WHERE written_at IS NOT NULL AND written_at < datetime('now', @cutoff)`)
    .run({ cutoff: `-${Math.max(1, Math.trunc(days))} days` }).changes;
}

module.exports = {
  open, get, update, listUnwritten, closeInterrupted, pruneWritten
};
