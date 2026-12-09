'use strict';

/**
 * Borrado definitivo de un video: primero el bucket, luego la fila.
 *
 * Esta es la unica ruta del sidecar que borra contenido real, asi que el
 * criterio de diseno es el contrario al del resto: en vez de calcular donde
 * hay que borrar, se LEE la clave que FreeFrame ya guardo en la base y se
 * comprueba que corresponda al asset pedido. Un prefijo calculado con un dato
 * de menos (`processed/{proyecto}/` en vez de `processed/{proyecto}/{asset}/{version}/`)
 * borraria el proyecto entero; por eso `abort.js` decidio en su dia no borrar
 * en linea. Aqui se permite, pero con el prefijo verificado contra el asset.
 *
 * Requisitos para que el borrado ocurra:
 *  - el usuario es editor o superior del proyecto;
 *  - el asset YA esta en la papelera (nunca se borra contenido vivo);
 *  - ninguna version sigue subiendo;
 *  - toda clave a borrar cae bajo `processed/{project_id}/{asset_id}/{uuid}/`.
 * Si algo no cuadra se responde error y no se borra absolutamente nada.
 */

const auth = require('../auth');
const db = require('../db');
const s3 = require('../s3');
const { requireUuid } = require('./shared');

const UUID = '[0-9a-fA-F-]{36}';

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

/**
 * Prefijo canonico del asset. Se construye con ids que vienen de la fila del
 * asset, nunca del cuerpo de la peticion.
 */
function assetPrefixPattern(projectId, assetId) {
  const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^processed/${escape(projectId)}/${escape(assetId)}/${UUID}(?:/|$)`);
}

/**
 * Comprueba que una clave pertenezca al asset. Devuelve el prefijo de la
 * version (con barra final) o null si la clave no pasa la validacion.
 */
function versionPrefixOf(key, pattern) {
  if (typeof key !== 'string' || !key) return null;
  if (!pattern.test(key)) return null;
  const parts = key.split('/');
  if (parts.length < 4) return null;
  return `${parts.slice(0, 4).join('/')}/`;
}

async function handle(req, res, ctx) {
  const user = await auth.authenticate(req, ctx.config);
  const assetId = requireUuid(req.params.assetId, 'asset_id');

  const asset = await db.findTrashedAssetForPurge(assetId);
  if (!asset) throw httpError('Asset not found', 404);

  await auth.requireProjectRole(asset.projectId, user, 'editor');

  if (!asset.deletedAt) {
    throw httpError('Asset must be in the trash before it can be purged', 409);
  }

  const uploading = asset.versions.some((version) => version.processingStatus === 'uploading');
  if (uploading) {
    throw httpError('Asset has an upload in progress', 409);
  }

  const pattern = assetPrefixPattern(asset.projectId, asset.assetId);
  const prefixes = new Set();

  for (const version of asset.versions) {
    for (const key of [version.keyRaw, version.keyProcessed, version.keyThumbnail]) {
      if (!key) continue;
      const prefix = versionPrefixOf(key, pattern);
      if (!prefix) {
        // Una sola clave fuera de sitio aborta el borrado completo: es preferible
        // dejar basura en el bucket que arriesgarse a tocar otro asset.
        throw httpError('Storage keys do not belong to this asset', 409);
      }
      prefixes.add(prefix);
    }
  }

  const keys = new Set();
  for (const prefix of prefixes) {
    for (const key of await s3.listKeysUnderPrefix(prefix)) {
      if (!pattern.test(key)) {
        throw httpError('Storage listing returned a foreign key', 409);
      }
      keys.add(key);
    }
  }

  const deletedObjects = await s3.deleteObjects([...keys]);
  await db.markAssetPurged(asset.assetId);

  console.log(`[ingest] purge asset=${asset.assetId} objetos=${deletedObjects} prefijos=${prefixes.size}`);

  res.json(200, {
    asset_id: asset.assetId,
    deleted_objects: deletedObjects,
    prefixes: [...prefixes]
  });
}

module.exports = { handle, assetPrefixPattern, versionPrefixOf };
