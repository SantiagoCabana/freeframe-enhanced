'use strict';

/**
 * Validacion de cuerpos de peticion y limites.
 *
 * FastAPI valida con Pydantic y devuelve 422 con una lista de errores. Aca se
 * replican los mismos limites a mano; el cliente ya sabe leer tanto un `detail`
 * de texto como una lista, asi que se usa texto por simplicidad.
 */

/** Un video largo en cuatro calidades ronda 2500 archivos; el tope deja margen. */
const MAX_FILES_PER_ASSET = 20000;

/** Firmar es HMAC local y no habla con S3, pero 500 URLs son ~400 KB de respuesta. */
const MAX_PRESIGN_BATCH = 500;

const PRESIGN_EXPIRY_SECONDS = 6 * 3600;

/** Un segmento de 6s ronda 1-3 MB; el tope corta subidas absurdas. */
const MAX_FILE_BYTES = 512 * 1024 * 1024;

const MAX_RENDITIONS = 10;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.status = 422;
  }
}

function requireUuid(value, field) {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new ValidationError(`${field} must be a valid UUID`);
  }
  return value.toLowerCase();
}

function optionalUuid(value, field) {
  if (value === undefined || value === null || value === '') return null;
  return requireUuid(value, field);
}

function requireString(value, field, maxLength) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ValidationError(`${field} is required`);
  }
  if (value.length > maxLength) {
    throw new ValidationError(`${field} exceeds ${maxLength} characters`);
  }
  return value;
}

function requireInt(value, field, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new ValidationError(`${field} must be an integer between ${min} and ${max}`);
  }
  return num;
}

function optionalNumber(value, field, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (value === undefined || value === null) return null;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < min || num > max) {
    throw new ValidationError(`${field} must be a number between ${min} and ${max}`);
  }
  return num;
}

module.exports = {
  MAX_FILES_PER_ASSET,
  MAX_PRESIGN_BATCH,
  PRESIGN_EXPIRY_SECONDS,
  MAX_FILE_BYTES,
  MAX_RENDITIONS,
  ValidationError,
  requireUuid,
  optionalUuid,
  requireString,
  requireInt,
  optionalNumber
};
