'use strict';

/**
 * Deteccion de aceleracion por hardware.
 *
 * Que FFmpeg liste un codificador NO significa que funcione: el binario se
 * compila con soporte para todos los backends, pero cada uno depende de
 * drivers presentes en la maquina. En el equipo de desarrollo, por ejemplo,
 * `h264_qsv` esta listado y falla al invocarlo, y `h264_vaapi` directamente
 * aborta el proceso con un fallo de assercion dentro de libva.
 *
 * Por eso la deteccion es empirica: se intenta codificar dos segundos de
 * video sintetico con cada backend y se conserva solo el que termina bien.
 * Cada intento corre en su propio proceso, asi que un backend que revienta
 * se lleva puesto ese proceso y no la aplicacion.
 *
 * El resultado se cachea en memoria porque el hardware no cambia mientras la
 * app esta abierta.
 */

const os = require('os');
const { runFfmpeg, killProcess } = require('../../../core/ffmpeg/runner');
const { IS_WINDOWS } = require('../../../core/ffmpeg/paths');
import type { ChildProcess } from 'node:child_process';
import type { LadderRung } from './ladder';

interface BackendBase {
  id: string;
  label: string;
  encoder: string;
  /**
   * `hwFrames` avisa que los frames llegan dentro de la tarjeta. Cambia el
   * formato de pixel: pedir yuv420p sobre frames de GPU los obliga a bajar a
   * memoria del sistema y deshace toda la ganancia.
   */
  encodeArgs: (rung: LadderRung, index: number, threads?: number, hwFrames?: boolean) => string[];
}

/**
 * Describe como mantener los frames dentro de la tarjeta de principio a fin.
 *
 * `decodeArgs` pide que la decodificacion ocurra en la GPU y que los frames
 * NO se bajen a memoria del sistema. `scaleFilter` escala sin bajarlos. Juntos
 * evitan las dos copias por frame que antes hacia el CPU.
 *
 * `uploadFilter` solo se usa en la prueba: `testsrc` genera frames en memoria
 * normal y hay que subirlos para poder probar el escalador de hardware.
 */
interface HardwarePipeline {
  decodeArgs: string[];
  uploadFilter: string;
  scaleFilter: (width: number, height: number) => string;
}

interface AcceleratedBackend extends BackendBase {
  platforms: NodeJS.Platform[];
  probeArgs: string[];
  pipeline: HardwarePipeline | null;
}

interface DetectedBackend extends BackendBase {
  accelerated: boolean;
  /** Cadena completa en GPU verificada: decodificar y escalar sin pasar por CPU. */
  pipeline: HardwarePipeline | null;
  attempted: Array<{ id: string; label: string; works: boolean; pipeline?: boolean }>;
  cpuInfo: { model: string; threads: number };
}

// Duracion de la prueba. Dos segundos alcanzan para que el codificador
// inicialice y emita frames; mas seria tiempo perdido en cada arranque.
const PROBE_DURATION = '2';
const PROBE_SIZE = '1280x720';

// Si un backend no respondio en este tiempo, no sirve: preferimos CPU antes
// que una sesion colgada.
const PROBE_TIMEOUT_MS = 25000;

/**
 * Backends ordenados por preferencia.
 *
 * NVENC primero porque es el mas rapido y el mas estable de los tres.
 * QSV va antes que VAAPI en Linux porque cuando ambos estan disponibles
 * sobre hardware Intel, QSV suele dar mejor calidad a igual bitrate.
 * AMF es exclusivo de Windows.
 */
const BACKENDS: AcceleratedBackend[] = [
  {
    id: 'nvenc',
    label: 'NVIDIA NVENC',
    encoder: 'h264_nvenc',
    platforms: ['win32', 'linux'],
    probeArgs: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-b:v', '2M'],
    pipeline: {
      // `cuda` como formato de salida del decodificador deja los frames en la
      // tarjeta. Sin esta linea FFmpeg los copia a memoria del sistema y el
      // escalado vuelve al CPU, que era el freno real.
      decodeArgs: ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda'],
      uploadFilter: 'format=nv12,hwupload_cuda',
      scaleFilter: (width: number, height: number) => `scale_cuda=w=${width}:h=${height}`
    },
    // NVENC ignora -crf; usa -cq con rate control constqp.
    encodeArgs: (rung: LadderRung, idx: number, _threads?: number, hwFrames?: boolean) => [
      `-c:v:${idx}`, 'h264_nvenc',
      `-preset:v:${idx}`, 'p4',
      `-rc:v:${idx}`, 'vbr',
      `-b:v:${idx}`, `${rung.videoKbps}k`,
      `-maxrate:v:${idx}`, `${rung.maxrateKbps}k`,
      `-bufsize:v:${idx}`, `${rung.bufsizeKbps}k`,
      `-profile:v:${idx}`, 'main',
      ...(hwFrames ? [] : [`-pix_fmt:v:${idx}`, 'yuv420p'])
    ]
  },
  {
    id: 'qsv',
    label: 'Intel Quick Sync',
    encoder: 'h264_qsv',
    platforms: ['win32', 'linux'],
    probeArgs: ['-c:v', 'h264_qsv', '-b:v', '2M'],
    pipeline: {
      decodeArgs: ['-hwaccel', 'qsv', '-hwaccel_output_format', 'qsv'],
      uploadFilter: 'format=nv12,hwupload=extra_hw_frames=64',
      scaleFilter: (width: number, height: number) => `scale_qsv=w=${width}:h=${height}`
    },
    encodeArgs: (rung: LadderRung, idx: number, _threads?: number, hwFrames?: boolean) => [
      `-c:v:${idx}`, 'h264_qsv',
      `-preset:v:${idx}`, 'faster',
      `-b:v:${idx}`, `${rung.videoKbps}k`,
      `-maxrate:v:${idx}`, `${rung.maxrateKbps}k`,
      `-profile:v:${idx}`, 'main',
      ...(hwFrames ? [] : [`-pix_fmt:v:${idx}`, 'nv12'])
    ]
  },
  {
    id: 'amf',
    label: 'AMD AMF',
    encoder: 'h264_amf',
    platforms: ['win32'],
    probeArgs: ['-c:v', 'h264_amf', '-b:v', '2M'],
    // AMF codifica en la tarjeta pero FFmpeg no trae un escalador de hardware
    // equivalente a scale_cuda para AMD en Windows. El escalado queda en CPU,
    // ahora con todos los hilos del presupuesto en vez de uno solo.
    pipeline: null,
    encodeArgs: (rung: LadderRung, idx: number) => [
      `-c:v:${idx}`, 'h264_amf',
      `-quality:v:${idx}`, 'balanced',
      `-b:v:${idx}`, `${rung.videoKbps}k`,
      `-maxrate:v:${idx}`, `${rung.maxrateKbps}k`,
      `-profile:v:${idx}`, 'main',
      `-pix_fmt:v:${idx}`, 'yuv420p'
    ]
  }
];

/**
 * Codificador por CPU. Es el respaldo y tambien la referencia de calidad:
 * a igual peso de archivo, x264 se ve mejor que cualquier codificador de
 * hardware. Solo se lo reemplaza porque la diferencia de velocidad es
 * grande y en videos largos importa mas terminar que exprimir el bitrate.
 */
const CPU_BACKEND: BackendBase = {
  id: 'cpu',
  label: 'CPU (libx264)',
  encoder: 'libx264',
  encodeArgs: (rung: LadderRung, idx: number, threads?: number) => [
    `-c:v:${idx}`, 'libx264',
    `-preset:v:${idx}`, 'veryfast',
    `-b:v:${idx}`, `${rung.videoKbps}k`,
    `-maxrate:v:${idx}`, `${rung.maxrateKbps}k`,
    `-bufsize:v:${idx}`, `${rung.bufsizeKbps}k`,
    `-profile:v:${idx}`, 'main',
    `-pix_fmt:v:${idx}`, 'yuv420p',
    ...(threads ? [`-threads:v:${idx}`, String(threads)] : [])
  ]
};

let cached: DetectedBackend | null = null;
let inFlight: Promise<DetectedBackend> | null = null;

/**
 * Corre una codificacion de prueba con un backend.
 *
 * Se usa `testsrc` en vez de un archivo real para no depender de que exista
 * nada en disco y para que la prueba mida solo el codificador.
 */
async function probeBackend(backend: AcceleratedBackend): Promise<boolean> {
  const args = [
    '-hide_banner',
    '-f', 'lavfi',
    '-i', `testsrc=size=${PROBE_SIZE}:rate=30:duration=${PROBE_DURATION}`
  ];

  // QSV y VAAPI necesitan que los frames esten en un formato que el
  // hardware acepte antes de subirlos a la GPU.
  if (backend.id === 'qsv') {
    args.push('-vf', 'format=nv12');
  }

  args.push(...backend.probeArgs, '-f', 'null', '-');
  return runProbe(args);
}

/**
 * Comprueba que el escalador de hardware funcione de verdad.
 *
 * El codificador puede andar perfecto y el escalador fallar igual: son
 * modulos distintos y `scale_cuda` depende de que el binario se haya
 * compilado con el SDK de NVIDIA. Se prueba el filtro completo, con dos
 * salidas de distinto tamano, que es exactamente la forma que va a tener la
 * conversion real. Si esto falla, la conversion usa el escalado por CPU.
 */
async function probePipeline(backend: AcceleratedBackend): Promise<boolean> {
  const pipeline = backend.pipeline;
  if (!pipeline) return false;

  const filter = [
    `[0:v]${pipeline.uploadFilter},split=2[a][b]`,
    `[a]${pipeline.scaleFilter(640, 360)}[aout]`,
    `[b]${pipeline.scaleFilter(320, 180)}[bout]`
  ].join(';');

  const args = [
    '-hide_banner',
    '-f', 'lavfi',
    '-i', `testsrc=size=${PROBE_SIZE}:rate=30:duration=${PROBE_DURATION}`,
    '-filter_complex', filter,
    '-map', '[aout]', ...backend.probeArgs,
    '-map', '[bout]', ...backend.probeArgs,
    '-f', 'null', '-'
  ];
  return runProbe(args);
}

/** Corre FFmpeg con plazo y mata el proceso si se cuelga. */
async function runProbe(args: string[]): Promise<boolean> {
  let child: ChildProcess | null = null;
  let timer: NodeJS.Timeout | null = null;
  try {
    const result = await Promise.race([
      runFfmpeg(args, { onSpawn: (spawned: ChildProcess) => { child = spawned; }, lowPriority: true }),
      new Promise<{ success: false; timedOut: true }>((resolve) => {
        timer = setTimeout(() => {
          killProcess(child);
          resolve({ success: false, timedOut: true });
        }, PROBE_TIMEOUT_MS);
      })
    ]);
    return Boolean(result && result.success);
  } catch (error) {
    // Un backend roto puede hacer que el proceso aborte. Eso llega aca como
    // error y significa exactamente lo que necesitamos saber: no sirve.
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Detecta el mejor codificador disponible probandolos en orden.
 *
 * Devuelve siempre un backend usable: si ninguno acelerado responde, cae a
 * CPU, que funciona en cualquier maquina.
 */
async function detectBackend(): Promise<DetectedBackend> {
  if (cached) return cached;
  // Si ya hay una deteccion corriendo, esperar esa en vez de lanzar otra
  // tanda de procesos de prueba.
  if (inFlight) return inFlight;

  inFlight = (async () => {
    const platform = process.platform;
    const attempted = [];

    for (const backend of BACKENDS) {
      if (!backend.platforms.includes(platform)) continue;
      const works = await probeBackend(backend);
      if (!works) {
        attempted.push({ id: backend.id, label: backend.label, works });
        continue;
      }
      // El codificador anda. Ahora se intenta tambien escalar dentro de la
      // tarjeta; si el driver o el binario no lo soportan se usa igual el
      // codificador y solo el escalado vuelve al CPU.
      const pipeline = await probePipeline(backend) ? backend.pipeline : null;
      attempted.push({ id: backend.id, label: backend.label, works, pipeline: Boolean(pipeline) });
      cached = {
        ...backend,
        pipeline,
        accelerated: true,
        attempted,
        cpuInfo: describeCpu()
      };
      return cached;
    }

    cached = {
      ...CPU_BACKEND,
      pipeline: null,
      accelerated: false,
      attempted,
      cpuInfo: describeCpu()
    };
    return cached;
  })();

  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}

function describeCpu(): { model: string; threads: number } {
  const cpus = os.cpus() || [];
  return {
    model: cpus.length ? String(cpus[0].model).trim() : 'desconocido',
    threads: cpus.length
  };
}

function resetCache(): void {
  cached = null;
  inFlight = null;
}

module.exports = {
  BACKENDS,
  CPU_BACKEND,
  PROBE_TIMEOUT_MS,
  detectBackend,
  probeBackend,
  probePipeline,
  describeCpu,
  resetCache,
  IS_WINDOWS
};
