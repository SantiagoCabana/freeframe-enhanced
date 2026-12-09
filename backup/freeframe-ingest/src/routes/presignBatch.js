'use strict';

/**
 * POST /hls-ingest/presign-batch
 *
 * Firma un lote de URLs PUT dentro del prefijo de la version.
 *
 * Se firma por lotes porque un HLS de cuatro calidades puede superar los 2000
 * archivos: una peticion por archivo saturaria la API sin necesidad.
 */

const auth = require('../auth');
const db = require('../db');
const paths = require('../paths');
const s3 = require('../s3');
const {
  MAX_PRESIGN_BATCH,
  MAX_FILE_BYTES,
  PRESIGN_EXPIRY_SECONDS,
  ValidationError,
  requireUuid
} = require('./shared');

function parseBody(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new ValidationError('Request body must be a JSON object');
  }

  const files = raw.files;
  if (!Array.isArray(files) || files.length === 0) {
    throw new ValidationError('files must be a non-empty array');
  }
  if (files.length > MAX_PRESIGN_BATCH) {
    throw new ValidationError(`files exceeds the ${MAX_PRESIGN_BATCH} item limit`);
  }

  const parsed = files.map((entry) => {
    if (!entry || typeof entry !== 'object') {
      throw new ValidationError('Each file must be an object');
    }
    const size = entry.size_bytes === undefined ? 0 : Number(entry.size_bytes);
    if (!Number.isFinite(size) || size < 0 || size > MAX_FILE_BYTES) {
      throw new ValidationError(`size_bytes must be between 0 and ${MAX_FILE_BYTES}`);
    }
    return { path: entry.path, sizeBytes: size };
  });

  return { versionId: requireUuid(raw.version_id, 'version_id'), files: parsed };
}

/**
 * Version que pertenece al usuario y sigue abierta para escritura.
 *
 * Una vez completada o abortada no se emiten mas URLs de escritura: si no,
 * cualquiera con el version_id podria sobrescribir un video ya publicado.
 */
async function loadOwnPendingVersion(versionId, user) {
  const version = await db.findVersionWithAsset(versionId);
  if (!version) {
    const error = new Error('Upload not found');
    error.status = 404;
    throw error;
  }
  if (version.version_created_by !== user.id) {
    const error = new Error('Not authorized for this upload');
    error.status = 403;
    throw error;
  }
  if (version.processing_status !== 'uploading') {
    const error = new Error('Upload is no longer open');
    error.status = 409;
    throw error;
  }
  return version;
}

async function handle(req, res, ctx) {
  // Autenticar antes de validar el cuerpo: sin token no corresponde revelar
  // que limites o campos espera el servicio.
  const user = await auth.authenticate(req, ctx.config);
  const body = parseBody(req.body);
  const version = await loadOwnPendingVersion(body.versionId, user);

  const prefix = paths.buildPrefix(version.project_id, version.asset_id, version.version_id);

  const targets = await Promise.all(
    body.files.map(async (entry) => {
      const relative = paths.safeRelativePath(entry.path);
      const { contentType, cacheControl } = paths.contentTypeFor(relative);
      const key = `${prefix}/${relative}`;

      // Defensa en profundidad: safeRelativePath ya rechazo el traversal, pero
      // se verifica que la clave final siga dentro del prefijo por si alguna
      // vez cambia la normalizacion.
      if (!key.startsWith(`${prefix}/`)) {
        const error = new Error('Path escapes prefix');
        error.status = 400;
        throw error;
      }

      return {
        path: relative,
        url: await s3.presignPut(key, contentType, PRESIGN_EXPIRY_SECONDS, cacheControl),
        content_type: contentType,
        cache_control: cacheControl
      };
    })
  );

  await db.touchVersion(version.version_id);

  res.json(200, { targets, expires_in: PRESIGN_EXPIRY_SECONDS });
}

module.exports = { handle, parseBody, loadOwnPendingVersion };
