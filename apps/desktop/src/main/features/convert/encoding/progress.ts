'use strict';

/**
 * Parser del stream que genera FFmpeg con `-progress pipe:1`.
 *
 * FFmpeg emite bloques de lineas `clave=valor` que terminan siempre
 * con `progress=continue` (o `progress=end` en el ultimo bloque):
 *
 *   frame=437
 *   out_time_us=15464490
 *   speed=15.5x
 *   progress=continue
 *
 * Los chunks de stdout no respetan los limites de linea ni de bloque,
 * asi que se acumulan en un buffer hasta tener lineas completas.
 *
 * Nota: `out_time_ms` esta mal nombrado en FFmpeg (reporta microsegundos,
 * igual que `out_time_us`). Se usa `out_time_us` para evitar la ambiguedad.
 */
interface ProgressFields {
  [key: string]: string | undefined;
}

export interface RawProgress {
  outTimeUs: number;
  speed: number;
  frame: number;
  done: boolean;
}

interface ProgressStats {
  percent: number | null;
  elapsedSec: number;
  etaSec: number | null;
}

export interface SpeedSummary {
  samples: number;
  average: number | null;
  min: number | null;
  max: number | null;
  last: number | null;
  dropped: boolean;
}

interface SpeedTracker {
  track: (speed: number) => boolean;
  summary: () => SpeedSummary;
}

function createProgressParser(onUpdate: (progress: RawProgress) => void): (chunk: string | Buffer) => void {
  let buffer = '';
  let current: ProgressFields = {};

  return function push(chunk: string | Buffer): void {
    buffer += chunk;

    // Se procesa hasta el ultimo salto de linea; el resto queda pendiente.
    const lastBreak = buffer.lastIndexOf('\n');
    if (lastBreak === -1) return;

    const lines = buffer.slice(0, lastBreak).split('\n');
    buffer = buffer.slice(lastBreak + 1);

    for (const line of lines) {
      const sep = line.indexOf('=');
      if (sep === -1) continue;

      const key = line.slice(0, sep).trim();
      const value = line.slice(sep + 1).trim();

      if (key !== 'progress') {
        current[key] = value;
        continue;
      }

      // `progress` cierra el bloque: recien ahi hay datos consistentes.
      onUpdate({
        outTimeUs: toMicroseconds(current),
        speed: toSpeed(current.speed),
        frame: Number.parseInt(current.frame || '', 10) || 0,
        done: value === 'end'
      });
      current = {};
    }
  };
}

/**
 * FFmpeg emite "N/A" mientras no tiene el dato, y en algunos builds
 * omite out_time_us. `out_time` (HH:MM:SS.micro) sirve de respaldo.
 */
function toMicroseconds(fields: ProgressFields): number {
  const raw = Number.parseInt(fields.out_time_us || '', 10);
  if (Number.isFinite(raw) && raw >= 0) return raw;

  const match = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(fields.out_time || '');
  if (!match) return 0;

  const [, h, m, s] = match;
  return Math.round(
    (Number(h!) * 3600 + Number(m!) * 60 + Number.parseFloat(s!)) * 1e6
  );
}

/** "15.5x" -> 15.5 ; "N/A" -> 0 */
function toSpeed(value?: string): number {
  const parsed = Number.parseFloat(value || '');
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/**
 * Convierte el avance en porcentaje y segundos restantes.
 * Sin duracion conocida no hay porcentaje posible (percent = null).
 */
function computeStats(
  { outTimeUs, speed }: Pick<RawProgress, 'outTimeUs' | 'speed'>,
  durationSec?: number | null
): ProgressStats {
  const elapsedSec = outTimeUs / 1e6;

  if (!durationSec || durationSec <= 0) {
    return { percent: null, elapsedSec, etaSec: null };
  }

  const percent = Math.min(99, Math.max(0, (elapsedSec / durationSec) * 100));
  const remaining = Math.max(0, durationSec - elapsedSec);
  const etaSec = speed > 0 ? Math.round(remaining / speed) : null;

  return { percent, elapsedSec, etaSec };
}

/** Muestras seguidas por debajo del umbral antes de dar la caida por real. */
const DROP_STREAK = 3;
/** Muestras necesarias para tener una referencia de velocidad fiable. */
const WARMUP_SAMPLES = 5;
/** Fraccion de la mejor velocidad por debajo de la cual se considera caida. */
const DROP_SHARE = 0.5;

/**
 * Resume la velocidad de FFmpeg a lo largo de una conversion.
 *
 * Varios usuarios reportaron que convertir se volvia lentisimo con la ventana
 * minimizada. Sin este resumen, el historial solo decia "empezo" y "termino":
 * no habia forma de distinguir un equipo lento de uno al que el sistema
 * relego. Guardar el promedio y la peor racha permite leer un reporte de
 * "se quedo parado" contra datos reales.
 *
 * `track` devuelve true UNA sola vez, cuando la velocidad lleva varias
 * muestras seguidas muy por debajo de la mejor observada: ese es el momento de
 * dejar constancia, sin repetirlo en cada bloque de progreso.
 */
function createSpeedTracker(): SpeedTracker {
  let samples = 0;
  let total = 0;
  let min: number | null = null;
  let max: number | null = null;
  let last: number | null = null;
  let streak = 0;
  let dropped = false;

  function track(speed: number): boolean {
    // FFmpeg emite 0 mientras no tiene el dato: no es una conversion lenta.
    if (!Number.isFinite(speed) || speed <= 0) return false;

    samples += 1;
    total += speed;
    last = speed;
    if (min === null || speed < min) min = speed;
    if (max === null || speed > max) max = speed;

    // Al arrancar, FFmpeg todavia no alcanzo su ritmo: comparar contra esas
    // primeras muestras marcaria una caida en cada conversion.
    if (dropped || samples <= WARMUP_SAMPLES || max === null) return false;

    streak = speed < max * DROP_SHARE ? streak + 1 : 0;
    if (streak < DROP_STREAK) return false;

    dropped = true;
    return true;
  }

  function summary(): SpeedSummary {
    return {
      samples,
      average: samples > 0 ? total / samples : null,
      min,
      max,
      last,
      dropped
    };
  }

  return { track, summary };
}

module.exports = { createProgressParser, computeStats, createSpeedTracker };
