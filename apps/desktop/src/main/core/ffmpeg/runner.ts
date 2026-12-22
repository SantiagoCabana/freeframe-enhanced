'use strict';

const { spawn } = require('child_process');
import type { ChildProcess } from 'node:child_process';
const { getFfmpegPath, ffmpegExists, IS_WINDOWS } = require('./paths');
const { requestHighQos } = require('../windows-qos');

/** Tope del log de stderr en memoria (una conversion larga emite mucho). */
const STDERR_LIMIT = 64 * 1024;

/**
 * Lineas rutinarias del muxer: una por cada segmento que abre para escribir.
 *
 * Son el 99% del log de una conversion HLS (un video de 20 minutos en cuatro
 * calidades emite miles) y no dicen nada. Cuando algo fallaba de verdad, estas
 * lineas llenaban el tope de memoria y despues el tope de la entrada del
 * reporte, asi que la linea que explicaba el fallo nunca llegaba a
 * `errores.txt`. Se descartan al vuelo y solo se deja constancia de cuantas.
 */
const NOISE_LINE = /\]\s+Opening\s+'.*'\s+for\s+(?:writing|reading)\s*$/i;

/**
 * Ejecuta FFmpeg con los argumentos dados.
 *
 * Los argumentos SIEMPRE se pasan como array (nunca string concatenado):
 * en Windows las rutas con espacios como C:\Users\Juan Perez\ rompen
 * cualquier intento de armar la linea de comandos a mano.
 *
 * @param {string[]} args
 * @param {object}   [options]
 * @param {(chunk: string) => void} [options.onStderr]
 * @param {(chunk: string) => void} [options.onStdout]
 * @param {(child: import('child_process').ChildProcess) => void} [options.onSpawn]
 * @returns {Promise<{ success: boolean, code: number|null, stderr: string, error?: string }>}
 */
interface RunOptions {
  onStderr?: (chunk: string) => void;
  onStdout?: (chunk: string) => void;
  onSpawn?: (child: ChildProcess) => void;
  lowPriority?: boolean;
}

interface RunResult {
  success: boolean;
  code: number | null;
  stderr: string;
  error?: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Acumula el log de FFmpeg descartando las lineas rutinarias del muxer.
 *
 * Trabaja por lineas completas y guarda el trozo final sin salto en `pending`:
 * un chunk de stderr puede cortar una linea por la mitad, y filtrar sobre el
 * texto partido dejaba pasar ruido o mutilaba mensajes reales.
 */
class StderrCollector {
  private kept = '';
  private pending = '';
  private skipped = 0;

  push(chunk: string): void {
    const text = this.pending + chunk;
    const lines = text.split('\n');
    // El ultimo elemento es lo que haya tras el ultimo salto: puede estar
    // incompleto, asi que espera al siguiente chunk.
    this.pending = lines.pop() ?? '';
    for (const line of lines) {
      if (NOISE_LINE.test(line)) {
        this.skipped += 1;
        continue;
      }
      this.kept += `${line}\n`;
    }
    if (this.kept.length > STDERR_LIMIT) this.kept = this.kept.slice(-STDERR_LIMIT);
  }

  /** Log util para reportar. Las lineas finales son las que explican el fallo. */
  value(): string {
    const tail = NOISE_LINE.test(this.pending) ? '' : this.pending;
    const note = this.skipped
      ? `\n[se omitieron ${this.skipped} linea(s) rutinaria(s) de escritura de segmentos]\n`
      : '';
    const full = this.kept + tail + note;
    return full.length > STDERR_LIMIT ? full.slice(-STDERR_LIMIT) : full;
  }
}

function spawnCommand(args: string[], lowPriority: boolean): { command: string; args: string[] } {
  if (lowPriority && !IS_WINDOWS) {
    // `nice` baja la prioridad de CPU sin shell ni concatenación de rutas. El
    // binario sigue recibiendo cada argumento de forma aislada y segura.
    return { command: 'nice', args: ['-n', '10', getFfmpegPath(), ...args] };
  }
  return { command: getFfmpegPath(), args };
}

/**
 * En Windows ya no se baja la clase de prioridad del proceso.
 *
 * `BelowNormal` parecia una cortesia con el resto del equipo, pero en los
 * procesadores hibridos (Intel 12a generacion en adelante) el planificador lo
 * interpreta como "esto no corre prisa" y manda FFmpeg a los nucleos de
 * eficiencia, de donde ya no vuelve. Combinado con la bajada de calidad de
 * servicio que Windows aplica al minimizar la ventana, una conversion podia
 * tardar el doble o parecer detenida. El modo Equilibrado sigue siendo
 * equilibrado por donde importa: usa el 40% de la CPU y un solo hilo de
 * filtros. Fuera de Windows se mantiene `nice`, que si respeta los nucleos.
 */

function runFfmpeg(args: string[], options: RunOptions = {}): Promise<RunResult> {
  const { onStderr, onStdout, onSpawn, lowPriority = false } = options;

  return new Promise((resolve) => {
    if (!ffmpegExists()) {
      resolve({
        success: false,
        code: null,
        stderr: '',
        error: `No se encontro el ejecutable FFmpeg en: ${getFfmpegPath()}`
      });
      return;
    }

    let child: ChildProcess;
    try {
      const invocation = spawnCommand(args, lowPriority);
      child = spawn(invocation.command, invocation.args, { windowsHide: true });
      // Windows hereda al hijo la calidad de servicio de la ventana: si esta
      // minimizada, FFmpeg arranca ya castigado. Se le pide alta calidad en
      // cuanto existe el proceso.
      requestHighQos(child.pid);
    } catch (err) {
      resolve({ success: false, code: null, stderr: '', error: errorMessage(err) });
      return;
    }

    if (typeof onSpawn === 'function') onSpawn(child);

    // FFmpeg escribe su log en stderr. Solo se conservan los ultimos
    // STDERR_LIMIT caracteres de lo que NO es ruido de muxer: en un error lo
    // util son las lineas finales, y una conversion larga puede emitir
    // megabytes de log.
    const collector = new StderrCollector();
    child.stderr?.on('data', (data: Buffer) => {
      const chunk = data.toString();
      collector.push(chunk);
      if (typeof onStderr === 'function') onStderr(chunk);
    });

    // Canal de `-progress pipe:1`, separado del log para no mezclarlos.
    if (typeof onStdout === 'function' && child.stdout) {
      child.stdout.on('data', (data: Buffer) => onStdout(data.toString()));
    }

    let settled = false;
    const settle = (result: RunResult): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    child.on('close', (code: number | null) => {
      settle({ success: code === 0, code, stderr: collector.value() });
    });

    child.on('error', (err: Error) => {
      settle({ success: false, code: null, stderr: collector.value(), error: err.message });
    });
  });
}

/**
 * Termina un proceso de FFmpeg.
 *
 * En Windows child.kill() solo mata el proceso directo y puede dejar
 * huerfanos, por eso se usa taskkill con /T (arbol completo) y /F (forzado).
 */
function killProcess(child: ChildProcess | null | undefined): void {
  if (!child || child.killed || child.exitCode !== null) return;

  if (IS_WINDOWS) {
    try {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
      return;
    } catch {
      // Si taskkill no esta disponible caemos al kill nativo.
    }
  }

  try {
    child.kill('SIGKILL');
  } catch {
    // El proceso ya habia terminado.
  }
}

module.exports = { runFfmpeg, killProcess, spawnCommand };
