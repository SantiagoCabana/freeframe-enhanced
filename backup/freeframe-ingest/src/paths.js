'use strict';

/**
 * Validacion de rutas relativas.
 *
 * Esta es la unica barrera entre el cliente y el bucket. Todo lo demas del
 * sidecar asume que una ruta que paso por aca es segura para concatenar con el
 * prefijo del servidor.
 *
 * Portado del parche Python que corria dentro de FreeFrame; se conserva el
 * comportamiento exacto para que el contrato con el cliente no cambie.
 */

const posix = require('path').posix;

/** Extensiones que puede contener un HLS y con que cabeceras se sirven. */
const CONTENT_TYPES = {
  '.m3u8': { contentType: 'application/vnd.apple.mpegurl', cacheControl: 'no-cache' },
  '.ts': { contentType: 'video/mp2t', cacheControl: 'max-age=31536000' },
  '.jpg': { contentType: 'image/jpeg', cacheControl: 'max-age=86400' }
};

const MASTER_NAME = 'master.m3u8';
const THUMBNAIL_NAME = 'thumbnail.jpg';

// Deliberadamente estrecho: estos nombres los genera nuestro cliente, no un
// humano. Nota: no incluye backslash, que algunos backends S3 interpretan
// distinto y podria usarse para escapar del prefijo.
const SAFE_PATH = /^[a-zA-Z0-9._/-]+$/;

const MAX_PATH_LENGTH = 500;

/** Error con status HTTP, para que el router no tenga que interpretarlo. */
class PathError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PathError';
    this.status = 400;
  }
}

/**
 * Devuelve la ruta normalizada o lanza PathError.
 *
 * Rechaza rutas absolutas, traversal, componentes vacios, extensiones fuera de
 * la lista blanca y caracteres fuera del alfabeto seguro.
 */
function safeRelativePath(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > MAX_PATH_LENGTH) {
    throw new PathError('Invalid path');
  }
  if (raw.includes('\\') || !SAFE_PATH.test(raw)) {
    throw new PathError(`Invalid characters in path: ${raw}`);
  }
  if (raw.startsWith('/')) {
    throw new PathError('Absolute paths are not allowed');
  }

  // normalize colapsa `a/./b` y resuelve `..`. Si el resultado difiere del
  // original, la ruta traia algo que no deberia.
  const normalised = posix.normalize(raw);
  if (normalised !== raw || normalised.startsWith('..') || normalised.startsWith('/')) {
    throw new PathError(`Unsafe path: ${raw}`);
  }
  if (normalised.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    throw new PathError(`Unsafe path: ${raw}`);
  }

  const ext = posix.extname(normalised).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(CONTENT_TYPES, ext)) {
    throw new PathError(`File type not allowed: ${ext || '(none)'}`);
  }

  return normalised;
}

/** Cabeceras con las que se firma un archivo segun su extension. */
function contentTypeFor(relativePath) {
  const ext = posix.extname(relativePath).toLowerCase();
  return CONTENT_TYPES[ext];
}

/**
 * Layout identico al que produce el worker de FreeFrame.
 *
 * Debe coincidir exactamente: el proxy HLS arma las claves concatenando este
 * prefijo con las rutas relativas escritas dentro de los .m3u8.
 */
function buildPrefix(projectId, assetId, versionId) {
  return `processed/${projectId}/${assetId}/${versionId}`;
}

module.exports = {
  CONTENT_TYPES,
  MASTER_NAME,
  THUMBNAIL_NAME,
  MAX_PATH_LENGTH,
  PathError,
  safeRelativePath,
  contentTypeFor,
  buildPrefix
};
