'use strict';

const auth = require('../auth');
const db = require('../db');
const paths = require('../paths');
const s3 = require('../s3');
const { PRESIGN_EXPIRY_SECONDS, ValidationError, requireUuid } = require('./shared');
const { randomUUID } = require('crypto');

const MAX_THUMBNAIL_BYTES = 10 * 1024 * 1024;
const CONTENT_TYPE = 'image/jpeg';
const CACHE_CONTROL = 'max-age=86400';

function parseBody(raw) {
  if (raw !== null && raw !== undefined && (typeof raw !== 'object' || Array.isArray(raw))) {
    throw new ValidationError('Request body must be a JSON object');
  }
  return raw || {};
}

async function loadEditableTarget(assetId, user) {
  const asset = await db.findAsset(assetId);
  if (!asset) {
    const error = new Error('Asset not found');
    error.status = 404;
    throw error;
  }
  await auth.requireProjectRole(asset.project_id, user, 'editor');
  const version = await db.findLatestReadyVersionWithMedia(assetId);
  if (!version) {
    const error = new Error('No ready video version found');
    error.status = 409;
    throw error;
  }
  return version;
}

function thumbnailKey(version, thumbnailId) {
  const prefix = paths.buildPrefix(version.project_id, version.asset_id, version.version_id);
  return `${prefix}/thumbnails/${thumbnailId}.jpg`;
}

async function presign(req, res, ctx) {
  const user = await auth.authenticate(req, ctx.config);
  const assetId = requireUuid(req.params.assetId, 'asset_id');
  parseBody(req.body);
  const version = await loadEditableTarget(assetId, user);
  const thumbnailId = randomUUID();
  const key = thumbnailKey(version, thumbnailId);
  const url = await s3.presignPut(key, CONTENT_TYPE, PRESIGN_EXPIRY_SECONDS, CACHE_CONTROL);
  res.json(200, {
    asset_id: assetId,
    version_id: version.version_id,
    thumbnail_id: thumbnailId,
    upload_url: url,
    content_type: CONTENT_TYPE,
    cache_control: CACHE_CONTROL,
    max_bytes: MAX_THUMBNAIL_BYTES,
    expires_in: PRESIGN_EXPIRY_SECONDS
  });
}

async function complete(req, res, ctx) {
  const user = await auth.authenticate(req, ctx.config);
  const assetId = requireUuid(req.params.assetId, 'asset_id');
  const body = parseBody(req.body);
  const requestedVersion = requireUuid(body.version_id, 'version_id');
  const thumbnailId = requireUuid(body.thumbnail_id, 'thumbnail_id');
  const version = await loadEditableTarget(assetId, user);
  if (requestedVersion !== version.version_id) {
    const error = new Error('Thumbnail target is no longer the latest ready version');
    error.status = 409;
    throw error;
  }
  const key = thumbnailKey(version, thumbnailId);
  const size = await s3.headObjectSize(key);
  if (!size) {
    const error = new Error('thumbnail.jpg not found in storage');
    error.status = 409;
    throw error;
  }
  if (size > MAX_THUMBNAIL_BYTES) {
    try {
      await s3.deleteObject(key);
    } catch (error) {
      console.warn(`[ingest] no se pudo eliminar una miniatura sobredimensionada: ${error.message}`);
    }
    const error = new Error('Thumbnail exceeds the 10 MB limit');
    error.status = 413;
    throw error;
  }
  const removed = await db.recordAndActivateThumbnail({
    id: thumbnailId,
    previousId: randomUUID(),
    assetId,
    versionId: version.version_id,
    mediaFileId: version.media_file_id,
    objectKey: key,
    previousKey: version.s3_key_thumbnail,
    sizeBytes: size,
    source: body.source === 'frame' ? 'frame' : 'upload'
  });
  for (const removedKey of removed) {
    try { await s3.deleteObject(removedKey); } catch (error) {
      console.warn(`[ingest] no se pudo podar una miniatura anterior: ${error.message}`);
    }
  }
  res.json(200, {
    asset_id: assetId,
    version_id: version.version_id,
    thumbnail_id: thumbnailId,
    thumbnail_key: key,
    size_bytes: size
  });
}

async function history(req, res, ctx) {
  const user = await auth.authenticate(req, ctx.config);
  const assetId = requireUuid(req.params.assetId, 'asset_id');
  await loadEditableTarget(assetId, user);
  const items = await db.listThumbnailHistory(assetId);
  const thumbnails = await Promise.all(items.map(async (item) => ({
    id: item.id,
    version_id: item.version_id,
    url: await s3.presignGet(item.object_key, 900),
    size_bytes: Number(item.size_bytes) || 0,
    source: item.source,
    is_active: item.is_active,
    created_at: item.created_at
  })));
  res.json(200, { thumbnails });
}

async function activate(req, res, ctx) {
  const user = await auth.authenticate(req, ctx.config);
  const assetId = requireUuid(req.params.assetId, 'asset_id');
  const body = parseBody(req.body);
  const thumbnailId = requireUuid(body.thumbnail_id, 'thumbnail_id');
  const version = await loadEditableTarget(assetId, user);
  const item = await db.activateThumbnail(assetId, thumbnailId, version.media_file_id);
  if (!item) {
    const error = new Error('Thumbnail not found'); error.status = 404; throw error;
  }
  res.json(200, { asset_id: assetId, thumbnail_id: thumbnailId, thumbnail_key: item.object_key });
}

module.exports = {
  MAX_THUMBNAIL_BYTES,
  CONTENT_TYPE,
  parseBody,
  loadEditableTarget,
  thumbnailKey,
  presign,
  complete,
  history,
  activate
};
