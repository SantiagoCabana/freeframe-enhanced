'use strict';

/**
 * POST /hls-ingest/initiate
 *
 * Reserva un asset y devuelve el prefijo del bucket donde subir el HLS.
 *
 * El asset queda en estado uploading: existe en la biblioteca pero no es
 * reproducible hasta que /complete verifique que el master llego al bucket.
 */

const auth = require('../auth');
const db = require('../db');
const paths = require('../paths');
const {
  MAX_FILES_PER_ASSET,
  MAX_RENDITIONS,
  ValidationError,
  requireUuid,
  optionalUuid,
  requireString,
  requireInt,
  optionalNumber
} = require('./shared');

function parseBody(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new ValidationError('Request body must be a JSON object');
  }

  const renditions = raw.renditions === undefined ? [] : raw.renditions;
  if (!Array.isArray(renditions) || renditions.length > MAX_RENDITIONS) {
    throw new ValidationError(`renditions must be an array of at most ${MAX_RENDITIONS} items`);
  }

  return {
    projectId: requireUuid(raw.project_id, 'project_id'),
    assetName: requireString(raw.asset_name, 'asset_name', 255),
    originalFilename: requireString(raw.original_filename, 'original_filename', 500),
    durationSeconds: optionalNumber(raw.duration_seconds, 'duration_seconds', { min: 0 }),
    width: optionalNumber(raw.width, 'width', { min: 1, max: 16384 }),
    height: optionalNumber(raw.height, 'height', { min: 1, max: 16384 }),
    fps: optionalNumber(raw.fps, 'fps', { min: 0, max: 1000 }),
    totalBytes: requireInt(raw.total_bytes, 'total_bytes', { min: 1 }),
    fileCount: requireInt(raw.file_count, 'file_count', { min: 1, max: MAX_FILES_PER_ASSET }),
    folderId: optionalUuid(raw.folder_id, 'folder_id'),
    renditions
  };
}

async function handle(req, res, ctx) {
  // Autenticar antes de validar el cuerpo, igual que FastAPI al resolver
  // primero las dependencias. Ademas evita devolverle a un desconocido pistas
  // sobre la forma del cuerpo que espera el servicio.
  const user = await auth.authenticate(req, ctx.config);
  const body = parseBody(req.body);

  // Mismo limite por archivo que aplica FreeFrame en el upload normal.
  if (ctx.config.maxUploadBytes && body.totalBytes > ctx.config.maxUploadBytes) {
    const error = new Error(`File exceeds the ${ctx.config.maxUploadBytes} byte limit`);
    error.status = 400;
    throw error;
  }

  const project = await db.findProject(body.projectId);
  if (!project) {
    const error = new Error('Project not found');
    error.status = 404;
    throw error;
  }

  await auth.requireProjectRole(body.projectId, user, 'editor');

  if (body.folderId) {
    const folder = await db.findFolder(body.folderId, body.projectId);
    if (!folder) {
      const error = new Error('Folder not found');
      error.status = 404;
      throw error;
    }
  }

  // Las rutas de playlist se validan aca y no en /complete: conviene rechazar
  // antes de que el cliente suba un gigabyte.
  for (const rendition of body.renditions) {
    if (!rendition || typeof rendition !== 'object') {
      throw new ValidationError('Each rendition must be an object');
    }
    paths.safeRelativePath(rendition.playlist_path);
  }

  const created = await db.createIngestRecords({
    projectId: body.projectId,
    assetName: body.assetName,
    folderId: body.folderId,
    userId: user.id,
    originalFilename: body.originalFilename,
    totalBytes: body.totalBytes,
    width: body.width,
    height: body.height,
    durationSeconds: body.durationSeconds,
    fps: body.fps,
    buildPrefix: paths.buildPrefix,
    masterName: paths.MASTER_NAME
  });

  console.log(
    `[ingest] initiate asset=${created.assetId} version=${created.versionId} ` +
    `files=${body.fileCount} bytes=${body.totalBytes} user=${user.id}`
  );

  res.json(200, {
    asset_id: created.assetId,
    version_id: created.versionId,
    s3_prefix: created.prefix
  });
}

module.exports = { handle, parseBody };
