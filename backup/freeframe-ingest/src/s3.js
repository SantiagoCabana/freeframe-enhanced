'use strict';

/**
 * Firma de URLs y consulta de objetos en el bucket.
 *
 * Replica la configuracion de FreeFrame (services/s3_service.py), que usa
 * SigV4 con addressing_style "path". Cloudflare R2 acepta ambos estilos, pero
 * si el sidecar firmara distinto que la API principal, dos partes del sistema
 * generarian URLs incompatibles sobre el mismo bucket.
 */

const {
  S3Client,
  HeadObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  GetObjectCommand,
  PutObjectCommand
} = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

let client = null;
let bucket = null;

function init(s3Config) {
  bucket = s3Config.bucket;
  client = new S3Client({
    region: s3Config.region,
    endpoint: s3Config.endpoint,
    // Equivalente a addressing_style="path" de boto3. R2 lo requiere cuando se
    // usa el endpoint de cuenta en vez de un dominio por bucket.
    forcePathStyle: true,
    credentials: {
      accessKeyId: s3Config.accessKeyId,
      secretAccessKey: s3Config.secretAccessKey
    }
  });
  return client;
}

function getClient() {
  if (!client) throw new Error('El cliente S3 no fue inicializado');
  return client;
}

function getBucket() {
  return bucket;
}

/**
 * URL firmada para subir un objeto.
 *
 * Content-Type y Cache-Control se declaran en el comando pero el firmante los
 * deja fuera de `X-Amz-SignedHeaders` (solo firma `host`), asi que NO quedan
 * grabados en el objeto por el solo hecho de firmar: es el cliente quien debe
 * mandarlos como cabeceras del PUT. Por eso el router los devuelve junto a la
 * URL y el uploader los reenvia tal cual.
 *
 * Importa para los segmentos: se sirven directo desde el bucket, y sin
 * Cache-Control el reproductor los vuelve a bajar en cada reproduccion.
 */
function presignPut(key, contentType, expiresIn, cacheControl) {
  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    ContentType: contentType,
    CacheControl: cacheControl
  });
  return getSignedUrl(getClient(), command, { expiresIn });
}

function presignGet(key, expiresIn) {
  const command = new GetObjectCommand({ Bucket: bucket, Key: key });
  return getSignedUrl(getClient(), command, { expiresIn });
}

/**
 * Tamano del objeto, o null si no existe.
 *
 * Se usa para verificar que el master llego al bucket antes de dar la subida
 * por buena. Un 404 no es un error del servicio: es la respuesta.
 */
async function headObjectSize(key) {
  try {
    const result = await getClient().send(
      new HeadObjectCommand({ Bucket: bucket, Key: key })
    );
    return typeof result.ContentLength === 'number' ? result.ContentLength : null;
  } catch (error) {
    const status = error?.$metadata?.httpStatusCode;
    if (status === 404 || error.name === 'NotFound' || error.name === 'NoSuchKey') {
      return null;
    }
    throw error;
  }
}

/** Elimina un objeto temporal o inválido sin alterar otros archivos HLS. */
async function deleteObject(key) {
  await getClient().send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

// S3 tope el lote de borrado en 1000 claves por peticion.
const DELETE_BATCH_SIZE = 1000;

/**
 * Lista todas las claves bajo un prefijo, paginando hasta agotarlo.
 *
 * El prefijo DEBE venir con barra final: sin ella, `processed/p/a/1` tambien
 * casaria con `processed/p/a/10`, y un borrado se llevaria versiones vecinas.
 * Quien llama es responsable de haberlo validado antes.
 */
async function listKeysUnderPrefix(prefix) {
  if (typeof prefix !== 'string' || !prefix.endsWith('/')) {
    throw new Error('El prefijo a listar debe terminar en "/"');
  }
  const keys = [];
  let token;
  do {
    const page = await getClient().send(new ListObjectsV2Command({
      Bucket: bucket,
      Prefix: prefix,
      ContinuationToken: token,
      MaxKeys: DELETE_BATCH_SIZE
    }));
    for (const item of page.Contents || []) {
      // Defensa adicional: si el bucket devolviera algo fuera del prefijo se
      // aborta en vez de arrastrarlo hacia el borrado.
      if (typeof item.Key !== 'string' || !item.Key.startsWith(prefix)) {
        throw new Error('El almacenamiento devolvio una clave fuera del prefijo');
      }
      keys.push(item.Key);
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return keys;
}

/**
 * Igual que `listKeysUnderPrefix` pero devolviendo tambien el tamano.
 *
 * El barrido de huerfanos necesita el peso para poder decir cuanto espacio se
 * recupera antes de borrar nada. Se mantiene aparte porque todos los demas
 * usos solo quieren claves y no deben cargar con mas datos de los necesarios.
 */
async function listObjectsUnderPrefix(prefix) {
  if (typeof prefix !== 'string' || !prefix.endsWith('/')) {
    throw new Error('El prefijo a listar debe terminar en "/"');
  }
  const objects = [];
  let token;
  do {
    const page = await getClient().send(new ListObjectsV2Command({
      Bucket: bucket,
      Prefix: prefix,
      ContinuationToken: token,
      MaxKeys: DELETE_BATCH_SIZE
    }));
    for (const item of page.Contents || []) {
      if (typeof item.Key !== 'string' || !item.Key.startsWith(prefix)) {
        throw new Error('El almacenamiento devolvio una clave fuera del prefijo');
      }
      objects.push({
        key: item.Key,
        sizeBytes: Number(item.Size) || 0,
        lastModified: item.LastModified instanceof Date ? item.LastModified.toISOString() : null
      });
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return objects;
}

/**
 * Borra un conjunto exacto de claves en lotes.
 *
 * Nunca recibe un prefijo: solo claves ya resueltas, para que el alcance del
 * borrado sea siempre una lista finita y auditable.
 */
async function deleteObjects(keys) {
  const pending = Array.isArray(keys) ? keys.filter((key) => typeof key === 'string' && key) : [];
  let deleted = 0;
  for (let index = 0; index < pending.length; index += DELETE_BATCH_SIZE) {
    const chunk = pending.slice(index, index + DELETE_BATCH_SIZE);
    const response = await getClient().send(new DeleteObjectsCommand({
      Bucket: bucket,
      Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true }
    }));
    if (response.Errors && response.Errors.length) {
      const first = response.Errors[0];
      throw new Error(`El almacenamiento rechazo un borrado: ${first.Code || 'desconocido'}`);
    }
    deleted += chunk.length;
  }
  return deleted;
}

module.exports = {
  DELETE_BATCH_SIZE,
  init,
  getClient,
  getBucket,
  presignPut,
  presignGet,
  headObjectSize,
  deleteObject,
  listKeysUnderPrefix,
  listObjectsUnderPrefix,
  deleteObjects
};
