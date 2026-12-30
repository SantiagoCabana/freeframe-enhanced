'use strict';

const activityLog = require('../../core/activity-log');
const resourceProfile = require('./encoding/resource-profile');

/**
 * Portero único de las conversiones.
 *
 * Antes cada cola (la pestaña Convertir y la cola de publicaciones) era
 * secuencial por separado, pero nada impedía que corrieran a la vez: con dos
 * archivos distintos había dos FFmpeg simultáneos, cada uno con el presupuesto
 * completo de hilos. El consumo real superaba lo que el perfil prometía y la
 * presión de disco se duplicaba.
 *
 * Este módulo es el único punto por el que se entra a convertir, de modo que
 * el límite de conversiones simultáneas no depende de que cada cola se porte
 * bien. El límite lo fija el perfil elegido: "Turbo (3 a la vez)" deja entrar
 * hasta tres y los otros perfiles, una sola.
 *
 * Ademas reserva memoria para el resto del sistema: si el equipo ya está
 * ajustado, la conversión espera su turno en vez de empujar al sistema contra
 * el límite. La espera es ACOTADA a proposito: si otra aplicación acapara la
 * memoria, la cola debe avanzar con aviso en lugar de quedarse detenida para
 * siempre.
 */

export interface GateWait {
  reason: 'slot' | 'memory';
  freeBytes: number;
  requiredBytes: number;
}

export interface GateOptions {
  /** Etiqueta legible para el registro (normalmente el nombre del archivo). */
  label?: string;
  /** Se llama cada vez que hay que esperar, para que la UI lo pueda mostrar. */
  onWait?: (info: GateWait) => void;
  /** Si devuelve true mientras se espera, se aborta la espera. */
  isCancelled?: () => boolean;
}

/** Tope absoluto de conversiones a la vez, sea cual sea el perfil. */
const MAX_PARALLEL = 3;

/**
 * Cuántas conversiones pueden correr ahora. Se lee en cada turno, así que
 * cambiar de perfil afecta a lo que viene después sin cortar lo que ya corre.
 */
function maxActive(): number {
  try {
    const limit = Number(resourceProfile.concurrencyLimit());
    if (!Number.isFinite(limit) || limit < 1) return 1;
    return Math.min(MAX_PARALLEL, Math.floor(limit));
  } catch {
    return 1;
  }
}

/**
 * Memoria que se le deja al sistema. En un equipo de 33 GB son 10 GB, que es
 * el margen que permite seguir trabajando mientras convierte.
 */
const MEMORY_RESERVE_SHARE = 0.30;
const MEMORY_RESERVE_MAX_BYTES = 10 * 1024 * 1024 * 1024;
const MEMORY_RESERVE_MIN_BYTES = 512 * 1024 * 1024;
const MEMORY_WAIT_TIMEOUT_MS = 120_000;
const MEMORY_POLL_MS = 2_000;

let active = 0;
const waiters: Array<() => void> = [];

function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => { setTimeout(resolve, ms); });
}

/** Memoria del sistema en bytes. `getSystemMemoryInfo` reporta en KiB. */
function systemMemory(): { total: number; free: number } {
  try {
    const info = process.getSystemMemoryInfo();
    const total = Number(info.total) * 1024;
    const free = Number(info.free) * 1024;
    return {
      total: Number.isFinite(total) && total > 0 ? total : 0,
      free: Number.isFinite(free) && free >= 0 ? free : 0
    };
  } catch {
    // Sin lectura de memoria no se bloquea nada: el portero sigue limitando
    // la concurrencia, que es la garantía principal.
    return { total: 0, free: 0 };
  }
}

function requiredFreeBytes(total: number): number {
  if (total <= 0) return 0;
  const share = Math.floor(total * MEMORY_RESERVE_SHARE);
  return Math.max(MEMORY_RESERVE_MIN_BYTES, Math.min(share, MEMORY_RESERVE_MAX_BYTES));
}

function formatGiB(bytes: number): string {
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function releaseSlot(): void {
  if (active > 0) active -= 1;
  wakeWaiters();
}

/** Despierta a tantos en espera como lugares libres haya. */
function wakeWaiters(): void {
  let free = maxActive() - active;
  while (free > 0 && waiters.length > 0) {
    const next = waiters.shift();
    if (next) next();
    free -= 1;
  }
}

/**
 * Espera a que haya memoria suficiente. Devuelve true si se liberó y false si
 * se agotó el plazo (la conversión igual continúa, pero queda registrado).
 */
async function waitForMemory(options: GateOptions): Promise<boolean> {
  const deadline = Date.now() + MEMORY_WAIT_TIMEOUT_MS;
  let announced = false;
  for (;;) {
    const { total, free } = systemMemory();
    const required = requiredFreeBytes(total);
    if (required <= 0 || free >= required) return true;
    if (options.isCancelled?.()) return true;
    if (Date.now() >= deadline) {
      activityLog.warning('Conversión',
        'Se empezó a convertir con poca memoria libre en el sistema.',
        `Libre ${formatGiB(free)} de ${formatGiB(total)}; se buscaba dejar ${formatGiB(required)}.`);
      return false;
    }
    if (!announced) {
      announced = true;
      options.onWait?.({ reason: 'memory', freeBytes: free, requiredBytes: required });
    }
    await sleep(MEMORY_POLL_MS);
  }
}

/**
 * Pide permiso para convertir. Devuelve la función que libera el turno, que
 * SIEMPRE hay que llamar (en un `finally`).
 */
async function acquire(options: GateOptions = {}): Promise<() => void> {
  let announcedSlot = false;
  while (active >= maxActive()) {
    if (options.isCancelled?.()) throw new Error('Conversión cancelada.');
    if (!announcedSlot) {
      announcedSlot = true;
      const { total, free } = systemMemory();
      options.onWait?.({ reason: 'slot', freeBytes: free, requiredBytes: requiredFreeBytes(total) });
    }
    await new Promise<void>((resolve) => { waiters.push(resolve); });
  }

  active += 1;
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    releaseSlot();
  };

  try {
    await waitForMemory(options);
  } catch (error) {
    release();
    throw error;
  }

  if (options.isCancelled?.()) {
    release();
    throw new Error('Conversión cancelada.');
  }
  return release;
}

function activeCount(): number {
  return active;
}

function waitingCount(): number {
  return waiters.length;
}

module.exports = {
  MAX_PARALLEL,
  maxActive,
  wakeWaiters,
  MEMORY_RESERVE_SHARE,
  MEMORY_RESERVE_MAX_BYTES,
  MEMORY_RESERVE_MIN_BYTES,
  MEMORY_WAIT_TIMEOUT_MS,
  requiredFreeBytes,
  systemMemory,
  acquire,
  activeCount,
  waitingCount
};
