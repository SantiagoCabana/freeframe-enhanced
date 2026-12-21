'use strict';

const { runFfmpeg } = require('./runner');

export interface ProbeInfo {
  ok: boolean;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string | null;
  audioCodec: string | null;
  videoKbps: number;
  gopSeconds: number | null;
  error?: string;
}

/**
 * Extrae metadatos de un video parseando la salida de `ffmpeg -i`.
 *
 * Se evita empaquetar ffprobe a proposito: son ~150 MB por plataforma
 * para datos que FFmpeg ya imprime en stderr al abrir el archivo.
 *
 * Sin archivo de salida FFmpeg termina con codigo != 0 y el mensaje
 * "At least one output file must be specified". Eso es lo esperado:
 * lo que interesa es el volcado de metadatos previo.
 *
 * @returns {Promise<{ ok: boolean, durationSec: number, width: number,
 *   height: number, fps: number, videoCodec: string|null,
 *   audioCodec: string|null, gopSeconds: number|null, error?: string }>}
 */
async function probe(inputFile: string): Promise<ProbeInfo> {
  const result = await runFfmpeg(['-hide_banner', '-i', inputFile]);
  const output = result.stderr || '';

  if (result.error) {
    return { ...emptyInfo(), error: result.error };
  }

  const info: ProbeInfo = {
    ok: false,
    durationSec: parseDuration(output),
    ...parseVideoStream(output),
    audioCodec: parseAudioCodec(output),
    gopSeconds: null
  };

  // Sin stream de video el archivo no sirve para HLS.
  if (!info.width || !info.height) {
    return { ...info, ok: false, error: 'El archivo no contiene un stream de video valido.' };
  }

  info.gopSeconds = await probeGopSeconds(inputFile, info.durationSec);

  return { ...info, ok: true };
}

/** Ventana analizada para estimar el GOP, en segundos. */
const GOP_SAMPLE_SECONDS = 60;

/**
 * Estima cada cuantos segundos aparece un keyframe.
 *
 * Es el dato que decide si el escalon superior se puede copiar sin
 * recodificar: el muxer HLS solo corta segmentos en keyframes, asi que
 * con un GOP mas largo que el segmento los cortes se estiran y el
 * cambio de calidad deja de funcionar.
 *
 * `-skip_frame nokey` descarta todo lo que no sea keyframe durante la
 * decodificacion, por lo que el analisis cuesta decimas de segundo
 * incluso en archivos de horas.
 *
 * @returns {Promise<number|null>} null si no se pudo medir
 */
async function probeGopSeconds(inputFile: string, durationSec: number): Promise<number | null> {
  const window = durationSec > 0
    ? Math.min(GOP_SAMPLE_SECONDS, Math.max(1, durationSec))
    : GOP_SAMPLE_SECONDS;

  const result = await runFfmpeg([
    '-hide_banner',
    '-skip_frame', 'nokey',
    '-t', String(window),
    '-i', inputFile,
    '-an',
    '-fps_mode', 'passthrough',
    '-f', 'null',
    '-'
  ]);

  if (!result.success) return null;

  const matches = String(result.stderr || '').match(/frame=\s*(\d+)/g);
  if (!matches || matches.length === 0) return null;

  const last = /frame=\s*(\d+)/.exec(matches[matches.length - 1]!);
  const keyframes = last ? Number.parseInt(last[1]!, 10) : 0;

  // Con 0 o 1 keyframe en la ventana no hay intervalo que medir.
  if (keyframes < 2) return null;

  return window / keyframes;
}

function emptyInfo(): ProbeInfo {
  return {
    ok: false,
    durationSec: 0,
    width: 0,
    height: 0,
    fps: 0,
    videoCodec: null,
    audioCodec: null,
    videoKbps: 0,
    gopSeconds: null
  };
}

/** "  Duration: 00:00:08.00, start: ..." -> 8 */
function parseDuration(output: string): number {
  const match = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(output);
  if (!match) return 0;

  const [, h, m, s] = match;
  return Number(h!) * 3600 + Number(m!) * 60 + Number.parseFloat(s!);
}

/**
 * "Stream #0:0[0x1](und): Video: h264 (Constrained Baseline) (avc1 / ...),
 *  yuv420p(progressive), 640x480 [SAR 1:1 DAR 4:3], 179 kb/s, 25 fps, ..."
 */
function parseVideoStream(output: string): Pick<ProbeInfo, 'width' | 'height' | 'fps' | 'videoCodec' | 'videoKbps'> {
  const line = findStreamLine(output, 'Video');
  if (!line) return { width: 0, height: 0, fps: 0, videoCodec: null, videoKbps: 0 };

  const codec = /Video:\s*([a-zA-Z0-9_]+)/.exec(line);

  // Se ignoran resoluciones dentro de corchetes (SAR/DAR) exigiendo
  // que la dimension no venga precedida por ':' o '['.
  const size = /(?:^|[\s,])(\d{2,5})x(\d{2,5})(?:[\s,]|$)/.exec(line);
  const fps = /([\d.]+)\s*fps/.exec(line);
  const bitrate = /,\s*(\d+)\s*kb\/s/.exec(line);

  return {
    width: size ? Number.parseInt(size[1]!, 10) : 0,
    height: size ? Number.parseInt(size[2]!, 10) : 0,
    fps: fps ? Number.parseFloat(fps[1]!) : 0,
    videoCodec: codec ? codec[1]! : null,
    // Bitrate del stream de video. Cuando el contenedor no lo declara
    // queda en 0 y el ladder usa entonces sus valores de referencia.
    videoKbps: bitrate ? Number.parseInt(bitrate[1]!, 10) : 0
  };
}

function parseAudioCodec(output: string): string | null {
  const line = findStreamLine(output, 'Audio');
  if (!line) return null;

  const match = /Audio:\s*([a-zA-Z0-9_]+)/.exec(line);
  return match ? match[1]! : null;
}

/**
 * Devuelve la primera linea de stream del tipo pedido.
 * Se descartan las lineas de "Output" por si el comando incluyera salida.
 */
function findStreamLine(output: string, kind: 'Video' | 'Audio'): string | null {
  const lines = output.split('\n');
  const marker = `: ${kind}: `;

  for (const line of lines) {
    if (line.includes('Stream #') && line.includes(marker)) return line;
  }
  return null;
}

module.exports = { probe };
