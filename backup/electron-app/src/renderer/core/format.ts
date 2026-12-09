'use strict';

/**
 * Formateo compartido por las vistas.
 * Vive aparte para que "12.4 MB" se escriba igual en Convertir,
 * Biblioteca y Subidas sin repetir la logica en cada una.
 */

/** Bytes -> "12.4 MB" / "1.20 GB". Devuelve '' si no hay dato util. */
export function formatSize(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

/** Segundos restantes -> "45s" / "3m 20s" / "1h 12m". */
export function formatEta(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '';
  if (seconds < 2) return '';
  if (seconds < 60) return `${Math.round(seconds)}s`;

  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m ${Math.round(seconds % 60)}s`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

/** Duracion de un video -> "8:05" / "1:20:03". */
export function formatDuration(seconds: number | null | undefined): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '';

  const total = Math.round(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;

  const pad = (n: number): string => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

/**
 * Fecha guardada por SQLite ("YYYY-MM-DD HH:MM:SS", en UTC) -> texto local.
 * SQLite no marca la zona horaria, asi que se agrega la Z explicitamente:
 * sin eso el navegador lo interpreta como hora local y el desfase
 * puede llegar a varias horas.
 */
export function formatDate(value: string | number | Date | null | undefined): string {
  if (!value) return '';

  const normalized = typeof value === 'string' && value.includes(' ')
    ? `${value.replace(' ', 'T')}Z`
    : value;

  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return '';

  return date.toLocaleString(undefined, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}
