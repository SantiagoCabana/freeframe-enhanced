'use strict';

/**
 * Cupos compartidos: deja correr a la vez como mucho `limit` tareas y pone en
 * fila al resto, en el orden en que llegaron.
 *
 * Lo usan las subidas para repartir la conexion: cada subida tiene sus propios
 * trabajadores, pero los PUT de TODAS juntas no pasan de este tope. Asi tres
 * videos subiendo a la vez no abren dieciocho conexiones y saturan la red.
 */

export interface Slots {
  /** Ejecuta `task` en cuanto haya cupo y lo libera al terminar, falle o no. */
  run: <T>(task: () => Promise<T>, signal?: AbortSignal) => Promise<T>;
  active: () => number;
  waiting: () => number;
}

interface Waiter {
  grant: () => void;
}

function abortError(): Error {
  const error = new Error('Se cancelo la espera.');
  error.name = 'AbortError';
  return error;
}

function createSlots(limit: number): Slots {
  const size = Math.max(1, Math.floor(limit));
  let running = 0;
  const queue: Waiter[] = [];

  function release(): void {
    const next = queue.shift();
    // El cupo pasa directo al siguiente: nunca baja a cero entre medio, asi
    // nadie que llegue en ese instante se cuela delante de la fila.
    if (next) next.grant();
    else running -= 1;
  }

  function acquire(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(abortError());
    if (running < size) {
      running += 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        grant() {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }
      };
      // Quien cancela mientras espera sale de la fila: dejarlo dentro le daria
      // un cupo que nadie va a usar.
      const onAbort = (): void => {
        const index = queue.indexOf(waiter);
        if (index >= 0) queue.splice(index, 1);
        reject(abortError());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      queue.push(waiter);
    });
  }

  async function run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await acquire(signal);
    try {
      return await task();
    } finally {
      release();
    }
  }

  return {
    run,
    active: () => running,
    waiting: () => queue.length
  };
}

module.exports = { createSlots };
