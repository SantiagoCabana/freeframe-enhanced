export interface UpdateStatus {
  /** Version que corre ahora mismo en este equipo. */
  current: string;
  /** Version publicada por el servidor, o null si todavia no se sabe. */
  available: string | null;
  /** Enlace de descarga validado, o null si no hay version publicada. */
  url: string | null;
  /** Nota corta del servidor sobre la version nueva. */
  notes: string | null;
}
