'use strict';

import type { Writable } from 'stream';

/**
 * Evita que escribir en la consola tumbe la app.
 *
 * Lanzada desde un gestor de AppImage o un acceso directo, la salida estandar
 * puede ser una tuberia cuyo lector ya cerro. Cada `console.error` produce
 * entonces EPIPE y, sin manejador, Electron lo muestra como error fatal del
 * proceso principal. Perder ese texto no importa: lo relevante ya queda en el
 * registro de actividad.
 */
function ignoreBrokenPipe(stream: Writable | null | undefined): void {
  if (!stream || typeof stream.on !== 'function') return;
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error && (error.code === 'EPIPE' || error.code === 'ERR_STREAM_DESTROYED')) return;
    throw error;
  });
}

function install(): void {
  ignoreBrokenPipe(process.stdout);
  ignoreBrokenPipe(process.stderr);
}

module.exports = { install, ignoreBrokenPipe };
