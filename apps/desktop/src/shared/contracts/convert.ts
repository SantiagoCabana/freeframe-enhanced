/**
 * Conversion a HLS: progreso, fases del trabajo y sondeo del archivo.
 */

import type { VideoId } from './common.js';
import type { RenditionDto } from './video.js';

export interface ConversionRendition extends RenditionDto {
  audioKbps: number;
  playlistPath: string;
}

export interface ConvertSuccess {
  success: true;
  outputDir: string;
  masterPlaylist: string;
  renditions: ConversionRendition[];
  usedCopy: boolean;
  backendId: string;
  backendLabel: string;
  thumbnailPath: string | null;
  sizeBytes: number;
  videoId?: VideoId;
  reused?: boolean;
  /**
   * Como se repartieron los recursos en esta conversion. Son opcionales
   * porque una conversion reutilizada no ejecuta FFmpeg: no hay perfil ni
   * presupuesto que informar, y inventarlos falsearia el informe de subidas.
   */
  resourceProfile?: ConversionResourceProfile;
  cpuBudget?: number;
  accelerated?: boolean;
}

export interface ConvertFailure {
  success: false;
  error: string;
  cancelled?: boolean;
}

export type ConvertResult = ConvertSuccess | ConvertFailure;

export interface ConversionProgress {
  file: string;
  percent: number | null;
  etaSec: number | null;
  speed: number | null;
  done: boolean;
}

export type ConversionJobPhase = 'hashing' | 'checking-cache' | 'waiting' | 'probing' | 'converting' | 'finishing' | 'cancelled' | 'error';

/** Motivo por el que una conversión espera su turno. */
export interface ConversionWaiting {
  file: string;
  reason: string;
}

export interface ConversionJobSnapshot {
  file: string;
  videoId: VideoId | null;
  phase: ConversionJobPhase;
  percent: number | null;
  etaSec: number | null;
  cancelled: boolean;
  startedAt: string;
}

export type ConversionBatchFileStatus = 'pending' | 'converting' | 'done' | 'error' | 'cancelled';

export interface ConversionBatchFile {
  file: string;
  status: ConversionBatchFileStatus;
  result: ConvertResult | null;
}

/** Estado completo del lote: alcanza para repintar la lista desde cero. */
export interface ConversionBatchState {
  running: boolean;
  total: number;
  completed: number;
  current: string | null;
  files: ConversionBatchFile[];
}

export interface ConversionBatchEvent {
  phase: 'start' | 'file-start' | 'file-done' | 'done';
  state: ConversionBatchState;
  file: string | null;
  result: ConvertResult | null;
}

export interface MediaProbeInfo {
  ok: boolean;
  width: number;
  height: number;
  durationSec: number;
  fps: number;
  videoCodec: string | null;
  audioCodec: string | null;
  videoKbps: number;
  gopSeconds: number | null;
  error?: string;
}

export type ConversionResourceProfile = 'turbo3' | 'turbo' | 'balanced';

export interface ConversionProbe {
  file: string;
  info: MediaProbeInfo;
  ladder: Array<{ name: string; width: number; height: number }>;
  backend: { id: string; label: string; accelerated: boolean } | null;
}
