'use strict';

/**
 * El lote de la pestaña Convertir, procesado en el proceso principal.
 *
 * Antes este bucle vivia en la ventana: convertia un archivo, esperaba el
 * resultado por IPC y recien ahi pedia el siguiente. Con la ventana minimizada
 * Chromium estrangula ese codigo, asi que el archivo en curso terminaba pero el
 * salto al siguiente podia quedarse esperando hasta que alguien restaurara la
 * ventana. Para quien dejaba seis videos convirtiendo y se iba, parecia que la
 * cola se habia pausado sola.
 *
 * Ahora la ventana solo pide arrancar y pinta lo que le llega. Si se recarga (o
 * se cae y `renderer-health` la revive) pregunta por `estado()` y se reconstruye
 * sin perder el lote.
 */

const { BrowserWindow } = require('electron');

const { convertFile } = require('./convert.service');
import type {
  ConversionBatchEvent,
  ConversionBatchFile,
  ConversionBatchFileStatus,
  ConversionBatchState,
  ConvertResult
} from '../../../shared/contracts/index';

interface BatchEntry {
  file: string;
  status: ConversionBatchFileStatus;
  result: ConvertResult | null;
}

let entries: BatchEntry[] = [];
let running = false;
let current: string | null = null;
let cancelledAll = false;
let loop: Promise<void> | null = null;

function toFile(entry: BatchEntry): ConversionBatchFile {
  return { file: entry.file, status: entry.status, result: entry.result };
}

function state(): ConversionBatchState {
  return {
    running,
    total: entries.length,
    completed: entries.filter((entry) => entry.status !== 'pending' && entry.status !== 'converting').length,
    current,
    files: entries.map(toFile)
  };
}

/**
 * Se emite a todas las ventanas y no al `sender` que pidio el lote: la ventana
 * puede recargarse a mitad del trabajo, y entonces el `WebContents` original ya
 * no existe. Mismo criterio que `sendJobSnapshot`.
 */
function broadcast(phase: ConversionBatchEvent['phase'], file: string | null, result: ConvertResult | null): void {
  const payload: ConversionBatchEvent = { phase, state: state(), file, result };
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('video:batch', payload);
  }
}

function statusFor(result: ConvertResult): ConversionBatchFileStatus {
  if (result.success) return 'done';
  return result.cancelled ? 'cancelled' : 'error';
}

async function run(): Promise<void> {
  broadcast('start', null, null);
  try {
    for (const entry of entries) {
      if (cancelledAll) {
        if (entry.status === 'pending') entry.status = 'cancelled';
        continue;
      }
      // Cancelar un archivo todavia en espera no tiene proceso que matar: solo
      // se marca, y el bucle lo saltea cuando le toca.
      if (entry.status !== 'pending') continue;

      entry.status = 'converting';
      current = entry.file;
      broadcast('file-start', entry.file, null);

      let result: ConvertResult;
      try {
        result = await convertFile(entry.file);
      } catch (error) {
        result = { success: false, error: error instanceof Error ? error.message : String(error) };
      }

      entry.result = result;
      entry.status = statusFor(result);
      current = null;
      broadcast('file-done', entry.file, result);
    }
  } finally {
    running = false;
    current = null;
    broadcast('done', null, null);
  }
}

/**
 * Arranca el lote y vuelve enseguida con el estado inicial: el renderer no debe
 * quedarse esperando a que termine todo.
 */
function start(files: string[]): ConversionBatchState {
  if (running) return state();
  const unique: string[] = [];
  for (const file of Array.isArray(files) ? files : []) {
    if (typeof file === 'string' && file && !unique.includes(file)) unique.push(file);
  }
  if (!unique.length) return state();

  entries = unique.map((file) => ({ file, status: 'pending' as ConversionBatchFileStatus, result: null }));
  running = true;
  cancelledAll = false;
  loop = run().finally(() => { loop = null; });
  return state();
}

/** Marca un archivo como cancelado; si ya se esta convirtiendo lo mata FFmpeg. */
function cancelFile(file: string): boolean {
  const entry = entries.find((item) => item.file === file);
  if (!entry) return false;
  if (entry.status === 'pending') {
    entry.status = 'cancelled';
    broadcast('file-done', file, null);
    return true;
  }
  return false;
}

/** Detiene el lote entero. Las conversiones vivas las corta `jobs.cancelAll`. */
function cancelAll(): number {
  if (!entries.length) return 0;
  cancelledAll = true;
  let pending = 0;
  for (const entry of entries) {
    if (entry.status === 'pending') {
      entry.status = 'cancelled';
      pending += 1;
    }
  }
  if (pending) broadcast('file-done', null, null);
  return pending;
}

function isRunning(): boolean {
  return running;
}

/** Solo para pruebas: deja el modulo como recien cargado. */
function reset(): void {
  entries = [];
  running = false;
  current = null;
  cancelledAll = false;
}

module.exports = { start, state, cancelFile, cancelAll, isRunning, reset, loopPromise: () => loop };
