/**
 * El video local: su ficha en la base, sus renditions y la biblioteca.
 */

import type { VideoId } from './common.js';
import type { UploadRow, UploadStatus } from './uploads.js';

export type VideoStatus = 'pending' | 'converting' | 'done' | 'error' | 'cancelled';

export interface RenditionDto {
  name: string;
  width: number;
  height: number;
  videoKbps: number;
  sizeBytes: number;
}

export interface VideoDto {
  id: VideoId;
  slug: string;
  title: string;
  sourcePath: string;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  outputDir: string | null;
  masterPlaylist: string | null;
  sizeBytes: number;
  usedCopy: boolean;
  status: VideoStatus;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  uploadStatus: UploadStatus;
  remoteUrl: string | null;
  uploadProgress: number;
  uploadError: string | null;
  uploadAssetId: string | null;
  uploadProjectId: string | null;
  uploadFolderId: string | null;
  contentHash: string | null;
  publications: UploadRow[];
  renditions: RenditionDto[];
}

export interface LibraryListOptions {
  limit?: number;
  offset?: number;
}

export interface LibraryStats {
  total: number;
  totalSize: number;
  done: number;
  failed: number;
}

export interface LibraryRefreshResult {
  scanned: number;
  imported: number;
  repaired: number;
  existing: number;
  invalid: number;
  conflicts: number;
  relinked: number;
  ambiguous: number;
  remoteChecked: boolean;
}
