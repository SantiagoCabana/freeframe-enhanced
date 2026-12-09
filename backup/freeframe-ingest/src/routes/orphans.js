'use strict';

/**
 * Objetos del bucket que ya no pertenecen a nada.
 *
 * Cuando una subida se corta a mitad (se cierra la aplicacion, se cae la red,
 * el usuario la cancela en el peor momento) los segmentos que ya habian llegado
 * al bucket se quedan ahi. La fila de la version queda marcada como fallida,
 * pero nadie borra los archivos: siguen pagando almacenamiento sin aparecer en
 * ninguna pantalla. Esto los encuentra y permite borrarlos.
 *
 * Esto solo busca fragmentos de subidas que NUNCA llegaron a ser un video. Un
 * video que existe en FreeFrame (vivo o en la papelera) tiene su propio boton de
 * borrado definitivo, que ya limpia el bucket; el barrido no debe cruzarse con
 * ese flujo ni opinar sobre nada que el usuario pueda gestionar el mismo.
 *
 * Como se decide que un objeto esta huerfano. Toda clave que escribe el sidecar
 * vive en `processed/{proyecto}/{asset}/{version}/...`, asi que se saca el
 * identificador de version y se busca su fila en `asset_versions`:
 *
 *   | Estado de la version                          | ¿Huerfano? |
 *   |-----------------------------------------------|------------|
 *   | no existe ninguna fila                        | si         |
 *   | `failed` (subida abortada)                    | si         |
 *   | `uploading` sin actividad en 24 h             | si         |
 *   | `uploading` con actividad reciente            | no, sube   |
 *   | `processing`                                  | no         |
 *   | `ready` (el video termino de subir)           | no         |
 *   | cualquier estado, pero el asset esta borrado  | no, es del usuario |
 *
 * Se lee de `asset_versions` y no de `media_files` a proposito: una version que
 * se corto a mitad de subida nunca llego a escribir su `s3_key_processed`, y
 * mirando solo las claves registradas se tomarian por huerfanos objetos de una
 * subida que todavia puede completarse.
 *
 * El margen de 24 h de `uploading` es el que protege una subida viva, y es
 * holgado a proposito: `presign-batch` refresca `last_activity_at` en cada lote
 * de firmas, asi que una subida que avanza no se acerca ni de lejos al limite.
 *
 * Tres frenos mas, porque esto borra datos:
 *   - rol `owner`: el barrido abarca todo el proyecto;
 *   - margen de cortesia: un objeto recien escrito nunca se toca, para no
 *     pisar una subida en curso cuya version aun no se haya registrado;
 *   - escanear y borrar son peticiones distintas, y el borrado solo acepta
 *     claves que el escaneo haya devuelto como huerfanas. Ninguna lista que
 *     llegue del cliente se borra a ciegas.
 *
 * Una clave que no tenga la forma esperada se reporta aparte y NUNCA se borra:
 * si algun dia FreeFrame cambia el layout, el barrido avisa en vez de arrasar.
 */

const auth = require('../auth');
const db = require('../db');
const s3 = require('../s3');
const { requireUuid } = require('./shared');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Margen de cortesia: nada escrito en las ultimas horas se considera huerfano.
const MIN_AGE_HOURS = 6;

// Una version `uploading` sin actividad en este tiempo se da por muerta. Es
// deliberadamente holgado: `presign-batch` marca actividad en cada lote, asi que
// una subida real nunca llega aca, y una pausada larga se puede reanudar antes.
const STALE_UPLOAD_HOURS = 24;

// Tope de claves que se devuelven en un escaneo, para no construir respuestas
// inmanejables. Si se alcanza, se avisa y basta con repetir el barrido.
const MAX_REPORTED = 5000;

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

/**
 * Identificador de version de una clave del layout conocido, o null.
 *
 * `processed/{proyecto}/{asset}/{version}/resto` → `{version}`.
 */
function versionIdOf(key, projectId) {
  if (typeof key !== 'string') return null;
  const parts = key.split('/');
  if (parts.length < 5) return null;
  if (parts[0] !== 'processed' || parts[1] !== projectId) return null;
  if (!UUID_RE.test(parts[2]) || !UUID_RE.test(parts[3])) return null;
  return parts[3].toLowerCase();
}

/**
 * Milisegundos de una marca de tiempo de la base o de S3.
 *
 * `pg` entrega `timestamptz` como `Date` y S3 como texto, asi que hay que
 * admitir las dos formas. Sin valor utilizable devuelve NaN y quien llama
 * decide: para una version eso significa "sin señales de vida".
 */
function toMillis(value) {
  if (!value) return NaN;
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : NaN;
}

/**
 * Por que los archivos de una version son basura, o null si no lo son.
 *
 * Devolver null no significa "no se sabe": significa que esos archivos tienen
 * dueño y el barrido no los toca. Es el caso de un video terminado, de uno que
 * todavia esta subiendo y de cualquiera que este en la papelera, porque ese ya
 * se borra con "Eliminar definitivamente".
 */
function classifyVersion(state, staleCutoff) {
  if (!state) return 'never_registered';
  // En la papelera manda el usuario, no el barrido.
  if (state.assetDeleted || state.versionDeleted) return null;
  if (state.processingStatus === 'failed') return 'aborted';
  if (state.processingStatus === 'uploading') {
    const activity = toMillis(state.lastActivityAt || state.createdAt);
    if (Number.isFinite(activity) && activity > staleCutoff) return null;
    return 'stale_upload';
  }
  // `ready` y `processing`: es un video, o esta a punto de serlo.
  return null;
}

/**
 * Recorre el prefijo del proyecto y separa lo huerfano de lo vivo.
 */
async function scanProject(projectId) {
  const states = new Map();
  for (const state of await db.listProjectVersionStates(projectId)) {
    states.set(state.id.toLowerCase(), state);
  }

  const now = Date.now();
  const objectCutoff = now - MIN_AGE_HOURS * 3600 * 1000;
  const staleCutoff = now - STALE_UPLOAD_HOURS * 3600 * 1000;

  const orphans = [];
  const unknownShape = [];
  const breakdown = {
    never_registered: { objects: 0, sizeBytes: 0 },
    aborted: { objects: 0, sizeBytes: 0 },
    stale_upload: { objects: 0, sizeBytes: 0 }
  };
  let orphanBytes = 0;
  let recentSkipped = 0;
  let protectedSkipped = 0;
  let truncated = false;

  for (const object of await s3.listObjectsUnderPrefix(`processed/${projectId}/`)) {
    const versionId = versionIdOf(object.key, projectId);
    if (!versionId) {
      if (unknownShape.length < MAX_REPORTED) unknownShape.push(object.key);
      continue;
    }

    const reason = classifyVersion(states.get(versionId), staleCutoff);
    if (!reason) {
      protectedSkipped += 1;
      continue;
    }

    // Margen de cortesia por objeto: un archivo recien escrito no se toca
    // aunque su version parezca muerta. Cubre la ventana entre el PUT y el
    // registro de la fila.
    const modified = toMillis(object.lastModified);
    if (Number.isFinite(modified) && modified > objectCutoff) {
      recentSkipped += 1;
      continue;
    }

    if (orphans.length >= MAX_REPORTED) {
      truncated = true;
      continue;
    }
    orphans.push({ key: object.key, sizeBytes: object.sizeBytes });
    orphanBytes += object.sizeBytes;
    breakdown[reason].objects += 1;
    breakdown[reason].sizeBytes += object.sizeBytes;
  }

  return { orphans, orphanBytes, unknownShape, recentSkipped, protectedSkipped, breakdown, truncated };
}

async function scan(req, res, ctx) {
  const user = await auth.authenticate(req, ctx.config);
  const projectId = requireUuid(req.params.projectId, 'project_id');
  await auth.requireProjectRole(projectId, user, 'owner');

  const result = await scanProject(projectId);

  console.log(`[ingest] orphans scan project=${projectId} huerfanos=${result.orphans.length}`);

  res.json(200, {
    project_id: projectId,
    objects: result.orphans.length,
    size_bytes: result.orphanBytes,
    keys: result.orphans.map((item) => item.key),
    unrecognised_keys: result.unknownShape,
    recent_skipped: result.recentSkipped,
    protected_skipped: result.protectedSkipped,
    never_registered_objects: result.breakdown.never_registered.objects,
    aborted_objects: result.breakdown.aborted.objects,
    stale_upload_objects: result.breakdown.stale_upload.objects,
    min_age_hours: MIN_AGE_HOURS,
    stale_upload_hours: STALE_UPLOAD_HOURS,
    truncated: result.truncated
  });
}

async function purge(req, res, ctx) {
  const user = await auth.authenticate(req, ctx.config);
  const projectId = requireUuid(req.params.projectId, 'project_id');
  await auth.requireProjectRole(projectId, user, 'owner');

  const requested = Array.isArray(req.body?.keys) ? req.body.keys : null;
  if (!requested) throw httpError('keys must be an array', 422);
  if (!requested.length) {
    res.json(200, { project_id: projectId, deleted_objects: 0, size_bytes: 0, skipped_objects: 0 });
    return;
  }

  // Se vuelve a escanear y solo se borra la interseccion. Asi la lista que llega
  // del cliente nunca decide por si sola que se elimina: si entre el escaneo y
  // la confirmacion un objeto dejo de ser huerfano, se queda donde esta.
  const result = await scanProject(projectId);
  const allowed = new Map(result.orphans.map((item) => [item.key, item.sizeBytes]));

  const keys = [];
  let freedBytes = 0;
  for (const key of requested) {
    if (typeof key !== 'string') throw httpError('keys must contain only strings', 422);
    if (!allowed.has(key)) continue;
    keys.push(key);
    freedBytes += allowed.get(key);
  }
  const rejected = requested.length - keys.length;

  const deletedObjects = keys.length ? await s3.deleteObjects(keys) : 0;

  console.log(`[ingest] orphans purge project=${projectId} objetos=${deletedObjects} ignorados=${rejected}`);

  res.json(200, {
    project_id: projectId,
    deleted_objects: deletedObjects,
    size_bytes: freedBytes,
    skipped_objects: rejected
  });
}

module.exports = {
  scan,
  purge,
  scanProject,
  versionIdOf,
  classifyVersion,
  MIN_AGE_HOURS,
  STALE_UPLOAD_HOURS,
  MAX_REPORTED
};
