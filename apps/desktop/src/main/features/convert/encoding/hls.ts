'use strict';

const path = require('path');

const { SEGMENT_SECONDS, buildLadder } = require('./ladder');
const { CPU_BACKEND } = require('./hardware');
const { planForConversion } = require('./resource-profile');
import type { LadderRung } from './ladder';
import type { ProbeInfo } from '../../../core/ffmpeg/probe';

interface HardwarePipeline {
  decodeArgs: string[];
  uploadFilter: string;
  scaleFilter: (width: number, height: number) => string;
}

interface EncoderBackend {
  id: string;
  label: string;
  accelerated?: boolean;
  pipeline?: HardwarePipeline | null;
  encodeArgs: (rung: LadderRung, index: number, threads?: number, hwFrames?: boolean) => string[];
}

interface FilterComplex {
  filter: string;
  labels: string[];
}

interface HlsOptions {
  inputFile: string;
  outputDir: string;
  info: ProbeInfo;
  ladder?: LadderRung[];
  backend?: EncoderBackend | null;
}

const MASTER_NAME = 'master.m3u8';
const PLAYLIST_NAME = 'playlist.m3u8';
const SEGMENT_PATTERN = 'seg_%03d.ts';

/**
 * Codecs que pueden ir dentro de un contenedor MPEG-TS sin recodificar.
 * Un video VP9 o AV1 hay que recodificarlo si o si.
 */
const COPYABLE_VIDEO = new Set(['h264']);
const COPYABLE_AUDIO = new Set(['aac', 'mp3']);

/**
 * Decide si el escalon superior se puede copiar en vez de recodificar.
 *
 * Copiar el rung mas alto ahorra cerca de la mitad del tiempo total,
 * pero solo es correcto cuando el video ya viene en un formato apto
 * para HLS y sus keyframes estan lo bastante juntos: el muxer solo
 * puede cortar segmentos en un keyframe, y con -c copy no puede crear
 * keyframes nuevos. Un GOP de 30s daria segmentos de 30s por mas que
 * se pida -hls_time 6, lo que arruina el cambio de calidad.
 */
function canCopyTopRung(info: ProbeInfo | null | undefined): boolean {
  if (!info || !info.ok) return false;
  if (!COPYABLE_VIDEO.has(String(info.videoCodec || '').toLowerCase())) return false;
  if (info.audioCodec && !COPYABLE_AUDIO.has(String(info.audioCodec).toLowerCase())) {
    return false;
  }
  // gopSeconds ausente = no se pudo medir: se recodifica por las dudas.
  if (typeof info.gopSeconds !== 'number' || !Number.isFinite(info.gopSeconds)) {
    return false;
  }
  return info.gopSeconds <= SEGMENT_SECONDS + 0.5;
}

/**
 * Construye el filter_complex que produce todas las escalas a partir de
 * una unica decodificacion.
 *
 * `split` duplica el stream decodificado en N ramas, de modo que el
 * archivo se lee y decodifica una sola vez sin importar cuantas
 * calidades se generen.
 */
function buildFilterComplex(
  rungs: LadderRung[],
  skipFirst: boolean,
  pipeline: HardwarePipeline | null = null
): FilterComplex | null {
  const scaled = skipFirst ? rungs.slice(1) : rungs;
  if (scaled.length === 0) return null;

  const labels = scaled.map((_, i) => `v${i}`);
  const parts = [];

  // Con cadena de hardware los frames ya vienen en la tarjeta y se escalan
  // ahi mismo. Sin ella se usa `scale`, que corre en CPU.
  const scaleOf = (rung: LadderRung) => (pipeline
    ? pipeline.scaleFilter(rung.width, rung.height)
    : `scale=w=${rung.width}:h=${rung.height}`);

  if (scaled.length === 1) {
    parts.push(`[0:v]${scaleOf(scaled[0]!)}[${labels[0]}out]`);
  } else {
    parts.push(`[0:v]split=${scaled.length}${labels.map((l) => `[${l}]`).join('')}`);
    scaled.forEach((rung, i) => {
      parts.push(`[${labels[i]}]${scaleOf(rung)}[${labels[i]}out]`);
    });
  }

  return {
    filter: parts.join(';'),
    labels: labels.map((l) => `[${l}out]`)
  };
}

/**
 * Arma la linea completa de FFmpeg para generar HLS multi-calidad.
 *
 * Todo sale de una sola invocacion: FFmpeg decodifica una vez y escribe
 * las N calidades en paralelo. Lanzar un proceso por calidad seria
 * mucho mas lento porque repetiria la decodificacion cada vez.
 */
function buildHlsArgs({ inputFile, outputDir, info, ladder, backend }: HlsOptions): {
  args: string[];
  rungs: LadderRung[];
  useCopy: boolean;
  backendId: string;
  backendLabel: string;
  resourceProfile: 'turbo3' | 'turbo' | 'balanced';
  cpuBudget: number;
  accelerated: boolean;
  hardwareScaling: boolean;
} {
  const rungs: LadderRung[] = ladder || buildLadder(info);
  if (!rungs.length) {
    throw new Error('No se pudo determinar la resolucion del video.');
  }

  // Sin backend explicito se usa CPU: es el unico que funciona en cualquier
  // maquina, y deja que quien llama decida si vale la pena detectar hardware.
  const encoder = backend || CPU_BACKEND;
  const accelerated = encoder.id !== 'cpu';
  const useCopy = canCopyTopRung(info) && rungs[0]!.isSourceHeight;
  const encoded = useCopy ? rungs.slice(1) : rungs;
  const resourcePlan = planForConversion(accelerated ? 0 : encoded.length, accelerated);

  // El smart-copy necesita el stream tal como vino del archivo. Si la
  // decodificacion se hiciera en la tarjeta, ese stream ya no estaria
  // disponible para copiar, asi que las dos optimizaciones no se combinan: se
  // prefiere la copia, que ahorra mas que escalar en hardware.
  const pipeline = (!useCopy && encoder.pipeline) ? encoder.pipeline : null;

  const args = ['-hide_banner', '-progress', 'pipe:1', '-nostats', '-y'];
  // Las opciones de decodificacion van ANTES de -i: aplican a la entrada.
  if (pipeline) args.push(...pipeline.decodeArgs);
  args.push('-i', inputFile);

  const complex = buildFilterComplex(rungs, useCopy, pipeline);
  if (complex) {
    if (resourcePlan.filterThreads) {
      args.push('-filter_threads', String(resourcePlan.filterThreads));
      args.push('-filter_complex_threads', String(resourcePlan.filterThreads));
    }
    args.push('-filter_complex', complex.filter);
  }

  // --- mapeo de video ---
  let videoIndex = 0;

  if (useCopy) {
    args.push('-map', '0:v:0', `-c:v:${videoIndex}`, 'copy');
    videoIndex += 1;
  }

  encoded.forEach((rung, i) => {
    if (!complex) throw new Error('No se pudo construir el filtro de video.');
    args.push('-map', complex.labels[i]!);
    // Las opciones del codificador van por stream y no de forma global:
    // aplicadas globalmente FFmpeg intenta pasarselas tambien al stream
    // copiado, que no tiene codificador, y aborta con "Error setting
    // option profile to value main".
    args.push(...encoder.encodeArgs(rung, videoIndex, resourcePlan.encoderThreads[i], Boolean(pipeline)));
    videoIndex += 1;
  });

  // --- mapeo de audio ---
  // Cada variante necesita su propia pista, aunque el contenido sea el
  // mismo: un cliente que baja 480p no debe arrastrar audio de 192k.
  const hasAudio = Boolean(info && info.audioCodec);
  if (hasAudio) {
    for (let i = 0; i < rungs.length; i += 1) {
      args.push('-map', 'a:0');
    }
    rungs.forEach((rung, i) => {
      args.push(`-c:a:${i}`, 'aac');
      args.push(`-b:a:${i}`, `${rung.audioKbps}k`);
      args.push(`-ac:${i}`, '2');
    });
  }

  // --- keyframes ---
  // Sin esto cada calidad elige sus propios keyframes y los segmentos no
  // coinciden entre variantes: al cambiar de calidad el player salta o
  // repite. Forzar un keyframe cada SEGMENT_SECONDS alinea los cortes.
  //
  // Con smart-copy no se aplica: el stream copiado conserva los
  // keyframes del original y es el muxer quien alinea los cortes de las
  // demas variantes con los de esa pista.
  if (encoded.length > 0 && !useCopy) {
    args.push('-force_key_frames', `expr:gte(t,n_forced*${SEGMENT_SECONDS})`);
    args.push('-sc_threshold', '0');
  }

  // --- opciones del muxer HLS ---
  args.push(
    '-f', 'hls',
    '-hls_time', String(SEGMENT_SECONDS),
    '-hls_playlist_type', 'vod',
    '-hls_list_size', '0',
    // Declara que cada segmento arranca en keyframe: habilita empezar a
    // reproducir desde cualquier punto sin descargar los anteriores.
    '-hls_flags', 'independent_segments',
    '-hls_segment_filename', path.join(outputDir, '%v', SEGMENT_PATTERN),
    '-master_pl_name', MASTER_NAME,
    '-var_stream_map', buildStreamMap(rungs, hasAudio),
    path.join(outputDir, '%v', PLAYLIST_NAME)
  );

  const threads = `${resourcePlan.cpuBudget}/${resourcePlan.logicalCpus} hilos`;
  const profileLabel = resourcePlan.profile === 'balanced'
    ? `Equilibrado · ${threads}`
    : resourcePlan.profile === 'turbo3'
      ? `Turbo (3 a la vez) · ${threads}`
      : (accelerated ? `Turbo (1 a la vez) · ${threads}` : 'Turbo (1 a la vez)');
  const engineLabel = pipeline ? `${encoder.label} (cadena completa)` : encoder.label;
  return {
    args,
    rungs,
    useCopy,
    backendId: encoder.id,
    backendLabel: `${profileLabel} · ${engineLabel}`,
    resourceProfile: resourcePlan.profile,
    cpuBudget: resourcePlan.cpuBudget,
    accelerated,
    hardwareScaling: Boolean(pipeline)
  };
}

/**
 * Describe que streams componen cada variante.
 * El `name` define ademas el nombre de la subcarpeta (reemplaza a %v).
 */
function buildStreamMap(rungs: LadderRung[], hasAudio: boolean): string {
  return rungs
    .map((rung, i) => (hasAudio
      ? `v:${i},a:${i},name:${rung.name}`
      : `v:${i},name:${rung.name}`))
    .join(' ');
}

module.exports = {
  MASTER_NAME,
  PLAYLIST_NAME,
  SEGMENT_PATTERN,
  buildHlsArgs,
  buildStreamMap,
  canCopyTopRung
};
