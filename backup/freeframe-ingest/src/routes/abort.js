'use strict';

/**
 * POST /hls-ingest/abort
 *
 * Marca la version como fallida tras una subida interrumpida.
 *
 * Los objetos que hayan quedado en el bucket no se borran aca: el barrido de
 * huerfanos de FreeFrame ya se ocupa, y borrar en linea abriria la puerta a que
 * un error de calculo del prefijo elimine datos ajenos.
 */

const auth = require('../auth');
const db = require('../db');
const { ValidationError, requireUuid } = require('./shared');
const { loadOwnPendingVersion } = require('./presignBatch');

function parseBody(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new ValidationError('Request body must be a JSON object');
  }
  return { versionId: requireUuid(raw.version_id, 'version_id') };
}

async function handle(req, res, ctx) {
  const user = await auth.authenticate(req, ctx.config);
  const body = parseBody(req.body);
  const version = await loadOwnPendingVersion(body.versionId, user);

  await db.abortVersion(version.version_id);

  console.log(`[ingest] abort version=${version.version_id} user=${user.id}`);

  res.empty(204);
}

module.exports = { handle, parseBody };
