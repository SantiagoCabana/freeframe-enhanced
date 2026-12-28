'use strict';

const { EventEmitter } = require('events');

/**
 * Servidor de FreeFrame con el que trabaja este equipo.
 *
 * La aplicacion ya no trae una direccion fija: el usuario la configura en
 * Herramientas y queda guardada en las preferencias locales. Asi el mismo
 * ejecutable sirve para cualquier instalacion y el codigo publico no revela
 * donde vive ninguna.
 *
 * Todo lo que habla con el servidor fuera de la sesion (avisos de version,
 * alertas criticas, enlaces a la web) lee de aqui, y sin servidor guardado
 * simplemente no hace nada.
 */

export interface ServerConfig {
  apiUrl: string;
  webUrl: string | null;
}

const KEY = 'freeframe.server';
const changes = new EventEmitter();

function preferences() {
  // Perezoso: los modulos que solo necesitan leer la direccion no deberian
  // arrastrar la base de datos al cargarse.
  return require('./db/preferences.repo');
}

function cleanUrl(value: unknown, protocols: string[]): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (!protocols.includes(url.protocol)) return null;
    if (url.username || url.password || url.search || url.hash) return null;
    return url.href.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function read(): ServerConfig | null {
  let stored: unknown = null;
  try { stored = preferences().get(KEY, null); } catch { return null; }
  if (!stored || typeof stored !== 'object') return null;
  const record = stored as { apiUrl?: unknown; webUrl?: unknown };
  const apiUrl = cleanUrl(record.apiUrl, ['https:']);
  if (!apiUrl) return null;
  return { apiUrl, webUrl: cleanUrl(record.webUrl, ['https:', 'http:']) };
}

function get(): ServerConfig | null {
  return read();
}

function apiUrl(): string | null {
  return read()?.apiUrl ?? null;
}

function webUrl(): string | null {
  return read()?.webUrl ?? null;
}

function save(config: ServerConfig): ServerConfig {
  const apiUrl = cleanUrl(config.apiUrl, ['https:']);
  if (!apiUrl) throw new Error('La dirección del servidor debe usar HTTPS.');
  const next = { apiUrl, webUrl: cleanUrl(config.webUrl, ['https:', 'http:']) };
  preferences().set(KEY, next);
  changes.emit('change', next);
  return next;
}

function clear(): void {
  try { preferences().remove(KEY); } catch { /* sin base no hay nada que borrar */ }
  changes.emit('change', null);
}

/** Avisa cuando cambia el servidor. Devuelve la funcion para dejar de escuchar. */
function onChange(listener: (config: ServerConfig | null) => void): () => void {
  changes.on('change', listener);
  return () => changes.off('change', listener);
}

module.exports = { KEY, get, apiUrl, webUrl, save, clear, onChange, cleanUrl };
