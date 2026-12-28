'use strict';

/**
 * Tiempo restante de una subida.
 *
 * Se calcula con la velocidad de los ultimos segundos, no con la media desde
 * el principio: la red cambia (otra subida termina, alguien empieza una
 * videollamada) y la media global tardaba minutos en reflejarlo.
 */

/** Ventana de muestras con la que se mide la velocidad. */
const WINDOW_MS = 20_000;
/** Por debajo de esto no hay datos suficientes y la cifra bailaria. */
const MIN_SPAN_MS = 3_000;
/** Mas de una semana no es una estimacion util. */
const MAX_ETA_SEC = 7 * 24 * 3600;

interface Sample {
  at: number;
  bytes: number;
}

export interface UploadEta {
  /** Anota cuanto se lleva subido y devuelve los segundos que faltan, o null. */
  sample: (uploadedBytes: number, totalBytes: number, now?: number) => number | null;
  /** Olvida las muestras: tras un corte la velocidad vieja ya no vale. */
  reset: () => void;
}

function createUploadEta(): UploadEta {
  let samples: Sample[] = [];

  function sample(uploadedBytes: number, totalBytes: number, now = Date.now()): number | null {
    if (!Number.isFinite(uploadedBytes) || !Number.isFinite(totalBytes) || totalBytes <= 0) return null;
    samples.push({ at: now, bytes: uploadedBytes });
    while (samples.length > 2 && now - (samples[1]?.at ?? now) >= WINDOW_MS) samples.shift();

    const first = samples[0];
    if (!first) return null;
    const span = now - first.at;
    const moved = uploadedBytes - first.bytes;
    if (span < MIN_SPAN_MS || moved <= 0) return null;

    const remaining = Math.max(0, totalBytes - uploadedBytes);
    const seconds = Math.round(remaining / (moved / (span / 1000)));
    return Math.min(seconds, MAX_ETA_SEC);
  }

  return {
    sample,
    reset: () => { samples = []; }
  };
}

module.exports = { createUploadEta, WINDOW_MS, MIN_SPAN_MS };
