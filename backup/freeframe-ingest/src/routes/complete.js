'use strict';

/**
 * POST /hls-ingest/complete
 *
 * Verifica que el HLS este en el bucket y marca la version reproducible.
 *
 * No se confia en la palabra del cliente: se consulta el bucket. Si el master
 * no esta, la version queda en uploading y el cliente puede reintentar sin
 * perder lo ya subido.
 */

const auth = require('../auth');
const db = require('../db');
const paths = require('../paths');
const s3 = require('../s3');
const { ValidationError, requireUuid } = require('./shared');
const { loadOwnPendingVersion } = require('./presignBatch');

function parseBody(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new ValidationError('Request body must be a JSON object');
  }
  const uploaded = raw.uploaded_bytes === undefined ? 0 : Number(raw.uploaded_bytes);
  if (!Number.isFinite(uploaded) || uploaded < 0) {
    throw new ValidationError('uploaded_bytes must be a non-negative number');
  }
  return {
    versionId: requireUuid(raw.version_id, 'version_id'),
    uploadedBytes: Math.round(uploaded)
  };
}

async function handle(req, res, ctx) {
  const user = await auth.authenticate(req, ctx.config);
  const body = parseBody(req.body);
  const version = await loadOwnPendingVersion(body.versionId, user);

  const mediaFile = await db.findMediaFile(version.version_id);
  if (!mediaFile) {
    const error = new Error('Upload record not found');
    error.status = 404;
    throw error;
  }

  const prefix = paths.buildPrefix(version.project_id, version.asset_id, version.version_id);

  const masterSize = await s3.headObjectSize(`${prefix}/${paths.MASTER_NAME}`);
  if (!masterSize) {
    const error = new Error('master.m3u8 not found in storage; upload it before completing');
    error.status = 409;
    throw error;
  }

  // El thumbnail es opcional: sin el la UI muestra el asset sin miniatura,
  // pero el video reproduce igual. Un fallo al consultarlo no puede tumbar una
  // subida que ya esta completa en el bucket.
  const thumbKey = `${prefix}/${paths.THUMBNAIL_NAME}`;
  let thumbnailKey = null;
  try {
    if (await s3.headObjectSize(thumbKey)) thumbnailKey = thumbKey;
  } catch (error) {
    console.warn(`[ingest] thumbnail probe failed for ${thumbKey}: ${error.message}`);
  }

  await db.completeVersion({
    versionId: version.version_id,
    prefix,
    thumbnailKey,
    uploadedBytes: body.uploadedBytes
  });

  console.log(
    `[ingest] complete asset=${version.asset_id} version=${version.version_id} ` +
    `bytes=${body.uploadedBytes} user=${user.id}`
  );

  res.json(200, {
    asset_id: version.asset_id,
    version_id: version.version_id,
    status: 'ready'
  });
}

module.exports = { handle, parseBody };
