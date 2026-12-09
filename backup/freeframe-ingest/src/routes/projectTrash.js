'use strict';

const auth = require('../auth');
const db = require('../db');
const s3 = require('../s3');
const { requireUuid } = require('./shared');

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function projectPrefix(kind, projectId) {
  return `${kind}/${projectId}/`;
}

function belongsToProjectStorage(key, projectId) {
  return typeof key === 'string' && (
    key.startsWith(projectPrefix('processed', projectId)) ||
    key.startsWith(projectPrefix('raw', projectId))
  );
}

async function list(req, res, ctx) {
  const user = await auth.authenticate(req, ctx.config);
  const [projects, purgedAssetIds, purgedFolderIds] = await Promise.all([
    db.listDeletedOwnedProjects(user.id, ctx.config.softDeleteRetentionDays),
    db.listPurgedAssetIds(user.id, ctx.config.softDeleteRetentionDays),
    db.listPurgedFolderIds(user.id, ctx.config.softDeleteRetentionDays)
  ]);
  res.json(200, {
    retention_days: ctx.config.softDeleteRetentionDays,
    purged_asset_ids: purgedAssetIds,
    purged_folder_ids: purgedFolderIds,
    projects: projects.map((project) => ({
      id: project.id,
      name: project.name,
      role: 'owner',
      deleted_at: project.deleted_at
    }))
  });
}

async function restore(req, res, ctx) {
  const user = await auth.authenticate(req, ctx.config);
  const projectId = requireUuid(req.params.projectId, 'project_id');
  const project = await db.restoreDeletedProject(
    projectId,
    user.id,
    ctx.config.softDeleteRetentionDays
  );
  if (!project) throw httpError('Deleted project not found or owner role required', 404);
  res.json(200, { id: project.id, name: project.name, role: 'owner' });
}

async function purge(req, res, ctx) {
  const user = await auth.authenticate(req, ctx.config);
  const projectId = requireUuid(req.params.projectId, 'project_id');
  const project = await db.findDeletedProjectForPurge(projectId);
  if (!project) throw httpError('Deleted project not found', 404);
  await auth.requireProjectRole(projectId, user, 'owner');

  if (project.versions.some((version) => version.processingStatus === 'uploading')) {
    throw httpError('Project has an upload in progress', 409);
  }

  const exactKeys = new Set(project.thumbnailKeys);
  const allowedExternalKeys = new Set(project.thumbnailKeys);
  if (project.posterKey) {
    exactKeys.add(project.posterKey);
    allowedExternalKeys.add(project.posterKey);
  }
  for (const version of project.versions) {
    for (const key of [version.keyRaw, version.keyProcessed, version.keyThumbnail]) {
      if (!key) continue;
      if (!belongsToProjectStorage(key, projectId) && !allowedExternalKeys.has(key)) {
        throw httpError('Storage keys do not belong to this project', 409);
      }
      exactKeys.add(key);
    }
  }

  const prefixes = [projectPrefix('processed', projectId), projectPrefix('raw', projectId)];
  const keys = new Set(exactKeys);
  for (const prefix of prefixes) {
    for (const key of await s3.listKeysUnderPrefix(prefix)) {
      if (!belongsToProjectStorage(key, projectId)) {
        throw httpError('Storage listing returned a foreign key', 409);
      }
      keys.add(key);
    }
  }

  const deletedObjects = await s3.deleteObjects([...keys]);
  await db.markProjectPurged(projectId);
  console.log(`[ingest] purge project=${projectId} objetos=${deletedObjects}`);
  res.json(200, {
    project_id: projectId,
    deleted_objects: deletedObjects,
    prefixes
  });
}

module.exports = { list, restore, purge, projectPrefix, belongsToProjectStorage };
