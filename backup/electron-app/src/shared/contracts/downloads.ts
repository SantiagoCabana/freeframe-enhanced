export interface DownloadQuality {
  id: string;
  label: string;
  width: number | null;
  height: number | null;
  bandwidth: number | null;
}

export interface DownloadSnapshot {
  id: string;
  assetId: string;
  /** Nombre del video, para que la cola pueda etiquetar la fila. */
  label: string;
  phase: 'queued' | 'downloading' | 'assembling' | 'checking' | 'done' | 'cancelled' | 'error';
  percent: number;
  error: string | null;
}
