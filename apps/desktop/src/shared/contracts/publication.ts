/**
 * Cola de publicacion: convierte y sube cada archivo en orden.
 */

import type { VideoId } from './common.js';
import type { UploadResult } from './uploads.js';

export type PublicationPhase = 'queued' | 'paused' | 'converting' | 'uploading' | 'done' | 'error' | 'cancelled';

export interface PublicationJobOptions {
  projectId?: string | null;
  folderId?: string | null;
  title?: string;
  assetId?: string | null;
}

export interface PublicationJobInput {
  id: string;
  label: string;
  filePath?: string | null;
  videoId?: VideoId | null;
  options: PublicationJobOptions;
}

export interface PublicationJobSnapshot extends PublicationJobInput {
  phase: PublicationPhase;
  videoId: VideoId | null;
  filePath: string | null;
  percent: number | null;
  etaSec: number | null;
  error: string | null;
  upload: UploadResult | null;
  createdAt: string;
  updatedAt: string;
  pausedFrom?: 'queued' | 'uploading';
  /**
   * Version que el servidor dejo abierta en el intento anterior. No es parte
   * del destino que elige el usuario, sino estado del intento: al reintentar se
   * retoma esa misma version para no reenviar lo que ya llego.
   */
  versionId?: string | null;
  /** Se perdio la conexion a mitad de la subida y se esta reintentando. */
  reconnecting?: boolean;
}
