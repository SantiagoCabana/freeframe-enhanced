'use strict';

/**
 * Borrado definitivo de una carpeta que ya esta en la papelera.
 *
 * Una carpeta no tiene prefijo propio en el bucket: las claves son
 * `processed/{proyecto}/{asset}/{version}/...` y el identificador de la carpeta
 * no aparece en ninguna parte. Por eso purgar una carpeta es purgar sus assets
 * uno por uno, con la misma mecanica ya probada en `purge.js`: se parte de las
 * claves que escribio FreeFrame, se comprueba que cada una pertenezca al asset
 * que se dice purgar y solo entonces se borra.
 *
 * Se recorre el subarbol completo de la carpeta. Borrar unicamente el primer
 * nivel dejaria los videos de las subcarpetas pagando almacenamiento sin
 * aparecer en ninguna pantalla, que es justo el problema que se queria evitar.
 *
 * Requisitos para que la peticion pase:
 *   - rol editor o superior en el proyecto;
 *   - la carpeta YA esta en la papelera;
 *   - ninguna version de ningun asset de dentro esta subiendo;
 *   - toda clave cae bajo el prefijo del asset correspondiente.
 *
 * Si algo no cuadra se responde error y no se borra absolutamente nada.
 */

const auth = require('../auth');
const db = require('../db');
const s3 = require('../s3');
const { requireUuid } = require('./shared');
const { assetPrefixPattern, versionPrefixOf } = require('./purge');

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

async function handle(req, res, ctx) {
  const user = await auth.authenticate(req, ctx.config);
  const folderId = requireUuid(req.params.folderId, 'folder_id');

  const folder = await db.findTrashedFolderForPurge(folderId);
  if (!folder) throw httpError('Deleted folder not found', 404);
  await auth.requireProjectRole(folder.projectId, user, 'editor');

  const uploading = folder.assets.some(
    (asset) => asset.versions.some((version) => version.processingStatus === 'uploading')
  );
  if (uploading) throw httpError('Folder has an upload in progress', 409);

  // Primero se valida TODO y solo despues se borra: asi una clave fuera de
  // sitio en el ultimo asset no deja los anteriores a medio purgar.
  const plan = [];
  for (const asset of folder.assets) {
    const pattern = assetPrefixPattern(folder.projectId, asset.assetId);
    const prefixes = new Set();
    for (const version of asset.versions) {
      for (const key of [version.keyRaw, version.keyProcessed, version.keyThumbnail]) {
        if (!key) continue;
        const prefix = versionPrefixOf(key, pattern);
        if (!prefix) throw httpError('Storage keys do not belong to this folder', 409);
        prefixes.add(prefix);
      }
    }
    plan.push({ assetId: asset.assetId, pattern, prefixes });
  }

  const keys = new Set();
  const prefixList = [];
  for (const entry of plan) {
    for (const prefix of entry.prefixes) {
      prefixList.push(prefix);
      for (const key of await s3.listKeysUnderPrefix(prefix)) {
        if (!entry.pattern.test(key)) throw httpError('Storage listing returned a foreign key', 409);
        keys.add(key);
      }
    }
  }

  const deletedObjects = await s3.deleteObjects([...keys]);
  await db.markFolderPurged(folder.folderIds);

  console.log(
    `[ingest] purge folder=${folder.folderId} assets=${folder.assets.length} objetos=${deletedObjects}`
  );

  res.json(200, {
    folder_id: folder.folderId,
    project_id: folder.projectId,
    deleted_assets: folder.assets.length,
    deleted_objects: deletedObjects,
    prefixes: prefixList
  });
}

module.exports = { handle };
