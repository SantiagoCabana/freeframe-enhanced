'use strict';

const auth = require('../auth');
const db = require('../db');
const paths = require('../paths');
const initiate = require('./initiate');
const { requireUuid } = require('./shared');

async function handle(req, res, ctx) {
  const user = await auth.authenticate(req, ctx.config);
  const assetId = requireUuid(req.params.assetId, 'asset_id');
  const body = initiate.parseBody(req.body);

  const asset = await db.findAsset(assetId);
  if (!asset) {
    const error = new Error('Asset not found');
    error.status = 404;
    throw error;
  }
  if (asset.project_id !== body.projectId) {
    const error = new Error('Asset not found in this project');
    error.status = 400;
    throw error;
  }
  await auth.requireProjectRole(asset.project_id, user, 'editor');

  for (const rendition of body.renditions) paths.safeRelativePath(rendition.playlist_path);

  const created = await db.createVersionRecords({
    assetId,
    projectId: asset.project_id,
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

  console.log(`[ingest] version asset=${assetId} version=${created.versionId} number=${created.versionNumber} user=${user.id}`);
  res.json(200, {
    asset_id: assetId,
    version_id: created.versionId,
    s3_prefix: created.prefix
  });
}

module.exports = { handle };
