'use strict';

/**
 * Escalera de calidades (ABR ladder) para HLS.
 *
 * La regla que ordena todo esto: NUNCA se hace upscale. Escalar 480p a
 * 1080p no agrega informacion, solo multiplica el peso del archivo y el
 * tiempo de conversion. Del ladder completo se toman unicamente los
 * escalones que estan por debajo o a la altura del video original.
 */

/** Duracion objetivo de cada segmento, en segundos. */
const SEGMENT_SECONDS = 6;

/**
 * Escalones disponibles, de mayor a menor.
 * Los bitrates siguen las recomendaciones de Apple para HLS y son los
 * que usan en la practica las plataformas de video.
 */
interface RungTemplate {
  name: string;
  height: number;
  videoKbps: number;
  audioKbps: number;
  maxrateFactor: number;
}

interface ProbeDimensions {
  width?: number | null;
  height?: number | null;
  videoKbps?: number | null;
}

export interface LadderRung {
  name: string;
  width: number;
  height: number;
  videoKbps: number;
  audioKbps: number;
  maxrateKbps: number;
  bufsizeKbps: number;
  isSourceHeight: boolean;
}

const RUNGS: readonly RungTemplate[] = [
  { name: '2160p', height: 2160, videoKbps: 12000, audioKbps: 192, maxrateFactor: 1.07 },
  { name: '1440p', height: 1440, videoKbps: 8000, audioKbps: 192, maxrateFactor: 1.07 },
  { name: '1080p', height: 1080, videoKbps: 5000, audioKbps: 128, maxrateFactor: 1.07 },
  { name: '720p', height: 720, videoKbps: 2800, audioKbps: 128, maxrateFactor: 1.07 },
  { name: '480p', height: 480, videoKbps: 1400, audioKbps: 128, maxrateFactor: 1.10 },
  { name: '360p', height: 360, videoKbps: 800, audioKbps: 96, maxrateFactor: 1.10 }
];

/** Cuantos escalones se generan segun la altura del original. */
const MAX_RUNGS = 4;

/**
 * Piso de bitrate. Por debajo de esto el video se ve mal en cualquier
 * resolucion, asi que el recorte por bitrate del original nunca baja mas.
 */
const MIN_VIDEO_KBPS = 150;

/**
 * Techo de bitrate para un escalon, dado el bitrate del original.
 *
 * Recodificar una calidad inferior a un bitrate MAYOR que el del original
 * es contraproducente: no puede verse mejor que la fuente, pero pesa mas
 * y tarda mas. Con un original de 638 kb/s, el escalon de 720p pedia
 * 2800 kbps y terminaba ocupando mas que el 1080p copiado sin tocar.
 *
 * El factor por resolucion refleja que una imagen mas chica necesita
 * menos bits para verse igual de bien: a la mitad de alto le alcanza con
 * cerca de la mitad del bitrate.
 */
function capForRung(rungHeight: number, sourceQuality: number, sourceKbps: number): number | null {
  if (!sourceKbps || sourceKbps <= 0) return null;

  const ratio = sourceQuality > 0
    ? Math.min(1, rungHeight / sourceQuality)
    : 1;

  // Se deja un 15% de margen sobre la proporcion lineal: el reescalado
  // introduce detalle nuevo en los bordes que consume algunos bits.
  const cap = Math.round(sourceKbps * ratio * 1.15);
  return Math.max(MIN_VIDEO_KBPS, cap);
}

/**
 * H.264 exige dimensiones pares (el submuestreo de croma yuv420p trabaja
 * en bloques de 2x2). Un ancho impar aborta la conversion.
 *
 * Se redondea al par mas cercano, no hacia abajo: 1920x1080 escalado a
 * 480 de alto da 853.33, y el ancho estandar de esa calidad es 854.
 * Truncar daria 852 y deformaria levemente la imagen.
 */
function toEven(value: number): number {
  return Math.max(0, Math.round(value / 2) * 2);
}

/**
 * Calcula el ancho que le corresponde a una altura manteniendo el aspect
 * ratio del original.
 */
function widthForHeight(sourceWidth: number, sourceHeight: number, targetHeight: number): number | null {
  if (!sourceWidth || !sourceHeight) return null;
  const ratio = sourceWidth / sourceHeight;
  return Math.max(2, toEven(targetHeight * ratio));
}

/**
 * Dimension que define la calidad de un video.
 *
 * En apaisado es la altura, pero en vertical (video de celular) es el
 * ancho: un 1080x1920 es "1080p vertical", no 1440p. Tomar siempre el
 * lado menor cubre los dos casos y tambien el cuadrado.
 */
function qualityDimension(width: number, height: number): number {
  return Math.min(width, height);
}

/**
 * Arma la escalera para un video concreto.
 *
 * @param {{width:number, height:number}} info  datos del probe
 * @returns {Array} escalones ordenados de mayor a menor calidad
 */
function buildLadder(info: ProbeDimensions | null | undefined): LadderRung[] {
  const sourceWidth = Number(info && info.width) || 0;
  const sourceHeight = Number(info && info.height) || 0;

  // Sin dimensiones no se puede decidir nada.
  if (!sourceWidth || !sourceHeight) return [];

  const isPortrait = sourceHeight > sourceWidth;
  const sourceQuality = qualityDimension(sourceWidth, sourceHeight);
  const sourceKbps = Number(info && info.videoKbps) || 0;

  // Margen del 5%: un video de 1078 de lado menor (recortes, aspect
  // ratios raros) debe contar como 1080p y no caer al escalon de abajo.
  const tolerance = sourceQuality * 1.05;
  const eligible = RUNGS.filter((rung) => rung.height <= tolerance);

  // Video mas chico que el escalon mas bajo: se conserva tal cual,
  // en su resolucion nativa.
  if (eligible.length === 0) {
    return [
      {
        name: `${sourceQuality}p`,
        height: toEven(sourceHeight),
        width: toEven(sourceWidth),
        videoKbps: 800,
        audioKbps: 96,
        maxrateKbps: Math.round(800 * 1.1),
        bufsizeKbps: 1600,
        isSourceHeight: true
      }
    ];
  }

  return eligible.slice(0, MAX_RUNGS).map((rung, index) => {
    // El escalon superior conserva las dimensiones exactas del original:
    // asi el smart-copy puede reusar el stream tal cual, sin reescalar.
    const isTop = index === 0;

    let width;
    let height;

    if (isTop) {
      width = toEven(sourceWidth);
      height = toEven(sourceHeight);
    } else if (isPortrait) {
      // En vertical el escalon fija el ancho y la altura se deriva.
      width = rung.height;
      height = widthForHeight(sourceHeight, sourceWidth, rung.height) ?? 2;
    } else {
      height = rung.height;
      width = widthForHeight(sourceWidth, sourceHeight, rung.height) ?? 2;
    }

    // El escalon superior copiado no se recodifica, asi que su bitrate es
    // el del original y no tiene sentido recortarlo.
    const cap = isTop ? null : capForRung(rung.height, sourceQuality, sourceKbps);
    const videoKbps = cap === null
      ? rung.videoKbps
      : Math.min(rung.videoKbps, cap);

    return {
      name: rung.name,
      height,
      width,
      videoKbps,
      audioKbps: rung.audioKbps,
      maxrateKbps: Math.round(videoKbps * rung.maxrateFactor),
      bufsizeKbps: videoKbps * 2,
      // Marca si el rung superior coincide con la resolucion nativa:
      // es la condicion para poder copiar el stream sin recodificar.
      isSourceHeight: isTop && Math.abs(sourceQuality - rung.height) <= 2
    };
  });
}

module.exports = {
  SEGMENT_SECONDS,
  RUNGS,
  MAX_RUNGS,
  MIN_VIDEO_KBPS,
  capForRung,
  buildLadder,
  widthForHeight,
  qualityDimension,
  toEven
};
