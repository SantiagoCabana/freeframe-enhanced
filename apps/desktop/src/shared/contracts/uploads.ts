/**
 * Subida de un video a FreeFrame: lo que se pide, su avance y su registro.
 */

import type { VideoId } from './common.js';
import type { ShareSummary } from './shares.js';

export type UploadStatus = 'not_uploaded' | 'queued' | 'uploading' | 'done' | 'error';
export type UploadPhase = 'preparing' | 'uploading' | 'finishing' | 'done';

export interface UploadOptions {
  videoId: VideoId;
  projectId?: string | null;
  folderId?: string | null;
  title?: string;
  assetId?: string | null;
}

export interface UploadResult {
  videoId: VideoId;
  publicationId?: number;
  assetId: string;
  versionId: string;
  status: string;
  /** Una versión nueva de un video ya publicado queda privada hasta publicarla. */
  isPrivate?: boolean | null;
  s3Prefix: string;
  totalFiles: number;
  totalBytes: number;
  share?: ShareSummary | null;
  shareWarning?: string;
}

export interface UploadProgress {
  videoId: VideoId;
  phase: UploadPhase;
  totalFiles: number;
  totalBytes: number;
  uploadedFiles: number;
  uploadedBytes: number;
  percent?: number;
}

export interface UploadError {
  videoId: VideoId;
  error: string;
  cancelled: boolean;
}

/**
 * Ciclo de vida de una publicacion, tal como va al informe `subidas.txt`.
 *
 * Casi todo es opcional porque el renglon se llena por partes a lo largo de
 * minutos: cuando empieza la conversion no se sabe nada de la subida, y si la
 * aplicacion se cierra antes de terminar, lo que ya estaba sellado se conserva
 * en la base y el informe lo publica como incompleto en vez de perderlo.
 */
export interface UploadReportRecord {
  jobId: string;
  videoId: VideoId | null;
  label: string;
  title: string | null;
  sourcePath: string | null;
  convertStartedAt: string | null;
  convertEndedAt: string | null;
  /** La conversion se reutilizo de uno anterior: no hubo trabajo de FFmpeg. */
  convertReused: boolean;
  uploadStartedAt: string | null;
  uploadEndedAt: string | null;
  attempts: number;
  outcome: 'done' | 'error' | 'cancelled' | 'interrupted' | null;
  error: string | null;
  backendId: string | null;
  backendLabel: string | null;
  profile: string | null;
  cpuBudget: number | null;
  accelerated: boolean | null;
  usedCopy: boolean | null;
  totalFiles: number | null;
  totalBytes: number | null;
  /** Momento en que el renglon ya se escribio en el TXT. */
  writtenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UploadRow {
  id: number;
  videoId: VideoId;
  provider: string;
  status: UploadStatus;
  progress: number;
  attempts: number;
  error: string | null;
  assetId: string | null;
  versionId: string | null;
  projectId: string | null;
  folderId: string | null;
  s3Prefix: string | null;
  remoteUrl: string | null;
  totalFiles: number | null;
  totalBytes: number | null;
  finishedAt: string | null;
  updatedAt: string;
}
