'use strict';

/**
 * Flujo completo del sidecar contra un Postgres real.
 *
 * Levanta una instancia temporal con el esquema espejo de FreeFrame, arranca el
 * servidor de verdad (no un mock) y ejercita los endpoints por HTTP,
 * verificando despues el estado de las filas en la base.
 *
 * El bucket se simula en memoria: lo que importa aca es la coordinacion entre
 * HTTP, Postgres y la firma. La prueba contra R2 real vive en r2.test.js.
 */

const path = require('path');
const jwt = require('jsonwebtoken');
const { randomUUID } = require('crypto');

const { TestPostgres, seed } = require('./harness');
const { FakeS3 } = require('./fakeS3');

const db = require('../src/db');
const s3 = require('../src/s3');
const auth = require('../src/auth');
const { createServer } = require('../src/server');

const JWT_SECRET = 'secreto-de-prueba-solo-para-tests';
const BUCKET = 'test-bucket';

let pass = 0;
let fail = 0;

function check(name, condition, detail) {
  if (condition) {
    pass += 1;
    console.log(`  PASS  ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${name}${detail ? ` -> ${detail}` : ''}`);
  }
}

function section(title) {
  console.log(`\n${title}`);
}

function accessToken(userId, { version = 1, type = 'access', expiresIn = '15m' } = {}) {
  return jwt.sign({ sub: userId, type, ver: version }, JWT_SECRET, { expiresIn });
}

/** Cliente HTTP contra el servidor bajo prueba. */
function makeClient(baseUrl) {
  return async function call(method, pathname, { token, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const response = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });

    let json = null;
    const text = await response.text();
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = { raw: text };
      }
    }
    return { status: response.status, body: json };
  };
}

/** Sube un archivo a la URL firmada, replicando lo que hace el uploader. */
async function putSigned(url, contentType, payload) {
  const response = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body: payload
  });
  return response.status;
}

async function main() {
  const pg = new TestPostgres();
  const fake = new FakeS3();
  let server = null;

  try {
    console.log('Levantando Postgres temporal...');
    pg.start();
    pg.loadSql(path.join(__dirname, 'schema.sql'));

    await fake.start();

    const config = {
      port: 0,
      databaseUrl: pg.url,
      jwtSecret: JWT_SECRET,
      jwtAlgorithm: 'HS256',
      s3: {
        bucket: BUCKET,
        endpoint: fake.endpoint,
        region: 'auto',
        accessKeyId: 'test-access-key',
        secretAccessKey: 'test-secret-key'
      },
      maxUploadBytes: 0,
      userCacheSeconds: 60,
      softDeleteRetentionDays: 30,
      skipSchemaCheck: false
    };

    const pool = db.init(config.databaseUrl);
    s3.init(config.s3);
    await db.initOwnedSchema();

    const ids = await seed(pool);

    server = createServer(config);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const call = makeClient(baseUrl);

    // ---------------------------------------------------------------
    section('Arranque y verificacion de esquema');

    const problems = await db.verifySchema();
    check('el esquema espejo satisface lo que el sidecar espera', problems.length === 0, problems.join(' | '));

    const health = await call('GET', '/health');
    check('GET /health responde 200', health.status === 200);
    check('health identifica el servicio', health.body?.service === 'freeframe-ingest');

    const healthHead = await fetch(`${baseUrl}/health`, { method: 'HEAD' });
    check('HEAD /health responde 200', healthHead.status === 200);
    check('HEAD /health no devuelve cuerpo', (await healthHead.text()) === '');

    const notFound = await call('POST', '/hls-ingest/inexistente', { body: {} });
    check('ruta desconocida devuelve 404', notFound.status === 404);

    // ---------------------------------------------------------------
    section('Autenticacion');

    const editorToken = accessToken(ids.editor);

    const noAuth = await call('POST', '/hls-ingest/initiate', { body: {} });
    check('sin token devuelve 401', noAuth.status === 401);
    check('el 401 trae detail', typeof noAuth.body?.detail === 'string');

    const badSig = await call('POST', '/hls-ingest/initiate', {
      token: jwt.sign({ sub: ids.editor, type: 'access', ver: 1 }, 'otro-secreto'),
      body: {}
    });
    check('token firmado con otro secreto devuelve 401', badSig.status === 401);

    const refreshTok = await call('POST', '/hls-ingest/initiate', {
      token: accessToken(ids.editor, { type: 'refresh' }),
      body: {}
    });
    check('refresh token devuelve 401', refreshTok.status === 401);

    const expired = await call('POST', '/hls-ingest/initiate', {
      token: accessToken(ids.editor, { expiresIn: '-1s' }),
      body: {}
    });
    check('token expirado devuelve 401', expired.status === 401);

    const deactivated = await call('POST', '/hls-ingest/initiate', {
      token: accessToken(ids.deactivated),
      body: {}
    });
    check('usuario desactivado devuelve 401', deactivated.status === 401);

    const staleVersion = await call('POST', '/hls-ingest/initiate', {
      token: accessToken(ids.editor, { version: 99 }),
      body: {}
    });
    check('token con ver desactualizado devuelve 401', staleVersion.status === 401);
    auth.clearCache();

    // ---------------------------------------------------------------
    section('initiate: validacion de cuerpo');

    const validBody = {
      project_id: ids.project,
      asset_name: 'Video de prueba',
      original_filename: 'video.mp4',
      duration_seconds: 120.5,
      width: 1920,
      height: 1080,
      fps: 30,
      total_bytes: 5_000_000,
      file_count: 12,
      renditions: [
        { name: '1080p', width: 1920, height: 1080, playlist_path: '1080p/playlist.m3u8' },
        { name: '720p', width: 1280, height: 720, playlist_path: '720p/playlist.m3u8' }
      ]
    };

    const emptyBody = await call('POST', '/hls-ingest/initiate', { token: editorToken, body: {} });
    check('cuerpo vacio devuelve 422', emptyBody.status === 422);

    const badUuid = await call('POST', '/hls-ingest/initiate', {
      token: editorToken,
      body: { ...validBody, project_id: "' OR 1=1--" }
    });
    check('project_id con inyeccion SQL devuelve 422', badUuid.status === 422);

    const badPlaylist = await call('POST', '/hls-ingest/initiate', {
      token: editorToken,
      body: {
        ...validBody,
        renditions: [{ name: 'x', width: 1, height: 1, playlist_path: '../../escape.m3u8' }]
      }
    });
    check('playlist_path con traversal devuelve 400', badPlaylist.status === 400);

    const tooManyFiles = await call('POST', '/hls-ingest/initiate', {
      token: editorToken,
      body: { ...validBody, file_count: 99999 }
    });
    check('file_count fuera de rango devuelve 422', tooManyFiles.status === 422);

    // ---------------------------------------------------------------
    section('initiate: permisos');

    const ghostProject = await call('POST', '/hls-ingest/initiate', {
      token: editorToken,
      body: { ...validBody, project_id: randomUUID() }
    });
    check('proyecto inexistente devuelve 404', ghostProject.status === 404);

    const outsider = await call('POST', '/hls-ingest/initiate', {
      token: accessToken(ids.outsider),
      body: validBody
    });
    check('usuario que no es miembro devuelve 403', outsider.status === 403);
    check('el mensaje es el de FreeFrame', outsider.body?.detail === 'Not a project member');

    const reviewer = await call('POST', '/hls-ingest/initiate', {
      token: accessToken(ids.reviewer),
      body: validBody
    });
    check('reviewer no alcanza para subir (403)', reviewer.status === 403);

    const crossFolder = await call('POST', '/hls-ingest/initiate', {
      token: editorToken,
      body: { ...validBody, folder_id: ids.otherFolder }
    });
    check('carpeta de otro proyecto devuelve 404', crossFolder.status === 404);

    const assetsBefore = await pool.query('SELECT count(*)::int AS n FROM assets');
    check('ningun intento fallido dejo assets huerfanos', assetsBefore.rows[0].n === 0,
      `hay ${assetsBefore.rows[0].n}`);

    // ---------------------------------------------------------------
    section('initiate: camino feliz');

    const initiated = await call('POST', '/hls-ingest/initiate', {
      token: editorToken,
      body: validBody
    });
    check('initiate responde 200', initiated.status === 200, JSON.stringify(initiated.body));

    const assetId = initiated.body?.asset_id;
    const versionId = initiated.body?.version_id;
    const prefix = initiated.body?.s3_prefix;

    check('devuelve asset_id', typeof assetId === 'string');
    check('devuelve version_id', typeof versionId === 'string');
    check('el prefijo sigue el layout del worker de FreeFrame',
      prefix === `processed/${ids.project}/${assetId}/${versionId}`, prefix);

    const assetRow = await pool.query('SELECT * FROM assets WHERE id = $1', [assetId]);
    check('el asset quedo en la base', assetRow.rowCount === 1);
    check('asset_type es video', assetRow.rows[0]?.asset_type === 'video');
    check('status es draft', assetRow.rows[0]?.status === 'draft');
    check('created_by es el editor', assetRow.rows[0]?.created_by === ids.editor);
    check('el nombre se guarda tal cual', assetRow.rows[0]?.name === 'Video de prueba');

    const versionRow = await pool.query('SELECT * FROM asset_versions WHERE id = $1', [versionId]);
    check('la version quedo en la base', versionRow.rowCount === 1);
    check('processing_status arranca en uploading',
      versionRow.rows[0]?.processing_status === 'uploading');
    check('version_number es 1', versionRow.rows[0]?.version_number === 1);

    const mediaRow = await pool.query('SELECT * FROM media_files WHERE version_id = $1', [versionId]);
    check('el media_file quedo en la base', mediaRow.rowCount === 1);
    check('s3_key_raw apunta al master', mediaRow.rows[0]?.s3_key_raw === `${prefix}/master.m3u8`);
    check('s3_key_processed sigue vacio antes de completar',
      mediaRow.rows[0]?.s3_key_processed === null);
    check('mime_type es el de HLS',
      mediaRow.rows[0]?.mime_type === 'application/vnd.apple.mpegurl');
    check('width se persiste', mediaRow.rows[0]?.width === 1920);
    check('height se persiste', mediaRow.rows[0]?.height === 1080);
    check('duration_seconds se persiste', Number(mediaRow.rows[0]?.duration_seconds) === 120.5);

    // ---------------------------------------------------------------
    section('presign-batch');

    const hlsFiles = [
      { path: '1080p/seg_000.ts', size_bytes: 1_200_000 },
      { path: '1080p/seg_001.ts', size_bytes: 1_100_000 },
      { path: '1080p/playlist.m3u8', size_bytes: 320 },
      { path: '720p/seg_000.ts', size_bytes: 700_000 },
      { path: '720p/playlist.m3u8', size_bytes: 310 },
      { path: 'thumbnail.jpg', size_bytes: 40_000 },
      { path: 'master.m3u8', size_bytes: 240 }
    ];

    const presigned = await call('POST', '/hls-ingest/presign-batch', {
      token: editorToken,
      body: { version_id: versionId, files: hlsFiles }
    });
    check('presign-batch responde 200', presigned.status === 200, JSON.stringify(presigned.body));
    check('devuelve una URL por archivo', presigned.body?.targets?.length === hlsFiles.length);
    check('expires_in son 6 horas', presigned.body?.expires_in === 21600);

    const targets = presigned.body?.targets || [];
    const byPath = new Map(targets.map((t) => [t.path, t]));
    check('el .ts se firma como video/mp2t',
      byPath.get('1080p/seg_000.ts')?.content_type === 'video/mp2t');
    check('el .m3u8 se firma como application/vnd.apple.mpegurl',
      byPath.get('master.m3u8')?.content_type === 'application/vnd.apple.mpegurl');
    check('el .jpg se firma como image/jpeg',
      byPath.get('thumbnail.jpg')?.content_type === 'image/jpeg');
    check('todas las URLs llevan firma SigV4',
      targets.every((t) => t.url.includes('X-Amz-Signature')));
    check('todas las URLs apuntan dentro del prefijo de la version',
      targets.every((t) => decodeURIComponent(new URL(t.url).pathname).includes(prefix)));
    check('ninguna URL escapa a otro proyecto',
      targets.every((t) => !decodeURIComponent(new URL(t.url).pathname).includes(ids.otherProject)));

    const badPath = await call('POST', '/hls-ingest/presign-batch', {
      token: editorToken,
      body: { version_id: versionId, files: [{ path: '../../../etc/passwd.ts', size_bytes: 10 }] }
    });
    check('traversal en presign devuelve 400', badPath.status === 400);

    const badExt = await call('POST', '/hls-ingest/presign-batch', {
      token: editorToken,
      body: { version_id: versionId, files: [{ path: 'malicioso.php', size_bytes: 10 }] }
    });
    check('extension no permitida devuelve 400', badExt.status === 400);

    const emptyFiles = await call('POST', '/hls-ingest/presign-batch', {
      token: editorToken,
      body: { version_id: versionId, files: [] }
    });
    check('lote vacio devuelve 422', emptyFiles.status === 422);

    const overBatch = await call('POST', '/hls-ingest/presign-batch', {
      token: editorToken,
      body: {
        version_id: versionId,
        files: Array.from({ length: 501 }, (_, i) => ({ path: `a/seg_${i}.ts`, size_bytes: 1 }))
      }
    });
    check('lote de 501 archivos devuelve 422', overBatch.status === 422);

    const hugeFile = await call('POST', '/hls-ingest/presign-batch', {
      token: editorToken,
      body: { version_id: versionId, files: [{ path: 'a/seg.ts', size_bytes: 600 * 1024 * 1024 }] }
    });
    check('archivo mayor a 512 MB devuelve 422', hugeFile.status === 422);

    const foreignVersion = await call('POST', '/hls-ingest/presign-batch', {
      token: accessToken(ids.owner),
      body: { version_id: versionId, files: [{ path: 'a/seg.ts', size_bytes: 10 }] }
    });
    check('otro usuario no puede firmar sobre una version ajena (403)', foreignVersion.status === 403);
    check('el mensaje lo explica', foreignVersion.body?.detail === 'Not authorized for this upload');

    const ghostVersion = await call('POST', '/hls-ingest/presign-batch', {
      token: editorToken,
      body: { version_id: randomUUID(), files: [{ path: 'a/seg.ts', size_bytes: 10 }] }
    });
    check('version inexistente devuelve 404', ghostVersion.status === 404);

    // ---------------------------------------------------------------
    section('complete: sin el master en el bucket');

    const prematureComplete = await call('POST', '/hls-ingest/complete', {
      token: editorToken,
      body: { version_id: versionId, uploaded_bytes: 3_000_000 }
    });
    check('completar sin master devuelve 409', prematureComplete.status === 409);
    check('el mensaje pide subir el master',
      /master\.m3u8 not found/.test(prematureComplete.body?.detail || ''));

    const stillUploading = await pool.query(
      'SELECT processing_status FROM asset_versions WHERE id = $1', [versionId]);
    check('la version sigue en uploading tras el 409',
      stillUploading.rows[0]?.processing_status === 'uploading');

    // ---------------------------------------------------------------
    section('Subida real a las URLs firmadas');

    let uploadedBytes = 0;
    let allOk = true;
    for (const target of targets) {
      const payload = Buffer.from(`contenido de ${target.path}`);
      const status = await putSigned(target.url, target.content_type, payload);
      if (status !== 200) allOk = false;
      uploadedBytes += payload.length;
    }
    check('todas las subidas firmadas fueron aceptadas', allOk);
    check('los objetos quedaron guardados bajo el prefijo correcto',
      hlsFiles.every((f) => fake.has(`${prefix}/${f.path}`)));
    check('el master esta en el bucket', fake.has(`${prefix}/master.m3u8`));
    check('el thumbnail esta en el bucket', fake.has(`${prefix}/thumbnail.jpg`));
    check('el Content-Type enviado coincide con el firmado',
      fake.objects.get(`${prefix}/1080p/seg_000.ts`)?.contentType === 'video/mp2t');

    // ---------------------------------------------------------------
    section('uploaded: reanudar una subida cortada');

    const uploadedNoAuth = await call('GET', `/hls-ingest/versions/${versionId}/uploaded`);
    check('listar lo subido sin credenciales devuelve 401', uploadedNoAuth.status === 401);

    const uploadedForeign = await call('GET', `/hls-ingest/versions/${versionId}/uploaded`, {
      token: accessToken(ids.owner)
    });
    check('otro usuario no puede ver lo subido de una version ajena (403)', uploadedForeign.status === 403);

    const uploadedGhost = await call('GET', `/hls-ingest/versions/${randomUUID()}/uploaded`, {
      token: editorToken
    });
    check('version inexistente devuelve 404', uploadedGhost.status === 404);

    const uploadedList = await call('GET', `/hls-ingest/versions/${versionId}/uploaded`, {
      token: editorToken
    });
    check('uploaded responde 200', uploadedList.status === 200, JSON.stringify(uploadedList.body));
    check('devuelve el asset de la version', uploadedList.body?.asset_id === assetId);
    check('devuelve el prefijo para no reconstruirlo en el cliente',
      uploadedList.body?.s3_prefix === prefix);
    check('lista los archivos ya subidos', uploadedList.body?.files?.length === hlsFiles.length);

    const uploadedByPath = new Map((uploadedList.body?.files || []).map((f) => [f.path, f.size_bytes]));
    check('las rutas son relativas al prefijo, como las que manda el cliente',
      uploadedByPath.has('1080p/seg_000.ts') && uploadedByPath.has('master.m3u8'));
    check('ninguna ruta incluye el prefijo del servidor',
      (uploadedList.body?.files || []).every((f) => !f.path.includes(prefix)));
    check('informa el tamano real del objeto para detectar un PUT cortado',
      uploadedByPath.get('1080p/seg_000.ts')
        === Buffer.byteLength('contenido de 1080p/seg_000.ts'));

    // ---------------------------------------------------------------
    section('complete: camino feliz');

    const completed = await call('POST', '/hls-ingest/complete', {
      token: editorToken,
      body: { version_id: versionId, uploaded_bytes: uploadedBytes }
    });
    check('complete responde 200', completed.status === 200, JSON.stringify(completed.body));
    check('el status devuelto es ready', completed.body?.status === 'ready');
    check('devuelve el asset_id correcto', completed.body?.asset_id === assetId);

    const readyVersion = await pool.query(
      'SELECT processing_status FROM asset_versions WHERE id = $1', [versionId]);
    check('la version quedo en ready', readyVersion.rows[0]?.processing_status === 'ready');

    const finalMedia = await pool.query(
      'SELECT * FROM media_files WHERE version_id = $1', [versionId]);
    check('s3_key_processed es el PREFIJO, no el master',
      finalMedia.rows[0]?.s3_key_processed === prefix, finalMedia.rows[0]?.s3_key_processed);
    check('s3_key_thumbnail apunta al thumbnail',
      finalMedia.rows[0]?.s3_key_thumbnail === `${prefix}/thumbnail.jpg`);
    check('file_size_bytes se actualizo con lo subido',
      Number(finalMedia.rows[0]?.file_size_bytes) === uploadedBytes);

    // Una vez publicada, la version ya no se puede enumerar: si no, este
    // endpoint serviria para listar el contenido de cualquier video ajeno.
    const uploadedClosed = await call('GET', `/hls-ingest/versions/${versionId}/uploaded`, {
      token: editorToken
    });
    check('listar lo subido de una version ya completada devuelve 409', uploadedClosed.status === 409);
    check('el mensaje lo explica', uploadedClosed.body?.detail === 'Upload is no longer open');

    // ---------------------------------------------------------------
    section('Miniatura manual sobre una version publicada');

    const reviewerThumb = await call('POST', `/hls-ingest/assets/${assetId}/thumbnail/presign`, {
      token: accessToken(ids.reviewer), body: {}
    });
    check('reviewer no puede cambiar la miniatura', reviewerThumb.status === 403);

    const outsiderThumb = await call('POST', `/hls-ingest/assets/${assetId}/thumbnail/presign`, {
      token: accessToken(ids.outsider), body: {}
    });
    check('usuario ajeno no puede cambiar la miniatura', outsiderThumb.status === 403);

    const thumbnailPresign = await call('POST', `/hls-ingest/assets/${assetId}/thumbnail/presign`, {
      token: editorToken, body: {}
    });
    check('editor obtiene firma para miniatura', thumbnailPresign.status === 200, JSON.stringify(thumbnailPresign.body));
    check('la firma apunta solo al thumbnail de la version lista',
      thumbnailPresign.body?.version_id === versionId
      && decodeURIComponent(new URL(thumbnailPresign.body?.upload_url).pathname)
        .includes(`${prefix}/thumbnails/${thumbnailPresign.body?.thumbnail_id}.jpg`));
    check('la miniatura manual se firma como JPEG', thumbnailPresign.body?.content_type === 'image/jpeg');

    const manualThumb = Buffer.from('miniatura manual nueva');
    const thumbPut = await putSigned(thumbnailPresign.body.upload_url, thumbnailPresign.body.content_type, manualThumb);
    check('la miniatura manual se sube a la URL firmada', thumbPut === 200);

    const wrongThumbComplete = await call('POST', `/hls-ingest/assets/${assetId}/thumbnail/complete`, {
      token: editorToken, body: { version_id: randomUUID(), thumbnail_id: thumbnailPresign.body.thumbnail_id }
    });
    check('no confirma una version distinta a la vigente', wrongThumbComplete.status === 409);

    const thumbnailComplete = await call('POST', `/hls-ingest/assets/${assetId}/thumbnail/complete`, {
      token: editorToken, body: {
        version_id: versionId, thumbnail_id: thumbnailPresign.body.thumbnail_id, source: 'upload'
      }
    });
    check('confirma la miniatura manual', thumbnailComplete.status === 200, JSON.stringify(thumbnailComplete.body));
    check('devuelve el tamano verificado en almacenamiento', thumbnailComplete.body?.size_bytes === manualThumb.length);
    const manualMedia = await pool.query('SELECT s3_key_thumbnail FROM media_files WHERE version_id = $1', [versionId]);
    const manualKey = `${prefix}/thumbnails/${thumbnailPresign.body.thumbnail_id}.jpg`;
    check('persiste la clave de miniatura en el media_file', manualMedia.rows[0]?.s3_key_thumbnail === manualKey);

    const thumbnailAgain = await call('POST', `/hls-ingest/assets/${assetId}/thumbnail/complete`, {
      token: editorToken, body: { version_id: versionId, thumbnail_id: thumbnailPresign.body.thumbnail_id }
    });
    check('confirmar de nuevo es idempotente', thumbnailAgain.status === 200);

    const oversizedPresign = await call('POST', `/hls-ingest/assets/${assetId}/thumbnail/presign`, {
      token: editorToken, body: {}
    });
    const oversized = Buffer.alloc(10 * 1024 * 1024 + 1, 1);
    await putSigned(oversizedPresign.body.upload_url, oversizedPresign.body.content_type, oversized);
    const oversizedComplete = await call('POST', `/hls-ingest/assets/${assetId}/thumbnail/complete`, {
      token: editorToken, body: {
        version_id: versionId, thumbnail_id: oversizedPresign.body.thumbnail_id
      }
    });
    check('rechaza una miniatura mayor a 10 MB', oversizedComplete.status === 413);
    const oversizedKey = `${prefix}/thumbnails/${oversizedPresign.body.thumbnail_id}.jpg`;
    check('elimina del almacenamiento la miniatura sobredimensionada', !fake.has(oversizedKey));

    const secondPresign = await call('POST', `/hls-ingest/assets/${assetId}/thumbnail/presign`, {
      token: editorToken, body: {}
    });
    const secondThumb = Buffer.from('segunda miniatura manual');
    await putSigned(secondPresign.body.upload_url, secondPresign.body.content_type, secondThumb);
    const secondComplete = await call('POST', `/hls-ingest/assets/${assetId}/thumbnail/complete`, {
      token: editorToken,
      body: { version_id: versionId, thumbnail_id: secondPresign.body.thumbnail_id, source: 'frame' }
    });
    check('una nueva miniatura queda activa', secondComplete.status === 200);
    const history = await call('GET', `/hls-ingest/assets/${assetId}/thumbnail/history`, {
      token: editorToken
    });
    check('el historial conserva la actual y las anteriores', history.status === 200
      && history.body?.thumbnails?.length >= 3);
    const activeHistory = history.body.thumbnails.find((item) => item.is_active);
    check('el historial marca una sola miniatura activa', activeHistory?.id === secondPresign.body.thumbnail_id
      && history.body.thumbnails.filter((item) => item.is_active).length === 1);
    const activatePrevious = await call('POST', `/hls-ingest/assets/${assetId}/thumbnail/activate`, {
      token: editorToken, body: { thumbnail_id: thumbnailPresign.body.thumbnail_id }
    });
    check('puede reactivar una miniatura anterior', activatePrevious.status === 200);
    const reactivatedMedia = await pool.query('SELECT s3_key_thumbnail FROM media_files WHERE version_id = $1', [versionId]);
    check('reactivar actualiza la portada visible', reactivatedMedia.rows[0]?.s3_key_thumbnail === manualKey);

    // ---------------------------------------------------------------
    section('Nueva version HLS sin duplicar el asset');

    const versionBody = {
      ...validBody,
      asset_name: 'Este nombre no debe reemplazar el asset',
      total_bytes: 900_000,
      file_count: 3,
      renditions: [
        { name: '720p', width: 1280, height: 720, playlist_path: '720p/playlist.m3u8' }
      ]
    };
    const newVersion = await call('POST', `/hls-ingest/assets/${assetId}/versions`, {
      token: editorToken,
      body: versionBody
    });
    check('editor puede iniciar una nueva version', newVersion.status === 200,
      JSON.stringify(newVersion.body));
    check('la nueva version conserva el asset_id', newVersion.body?.asset_id === assetId);
    check('la nueva version usa otro version_id', newVersion.body?.version_id !== versionId);
    check('la nueva version usa un prefijo aislado',
      newVersion.body?.s3_prefix === `processed/${ids.project}/${assetId}/${newVersion.body?.version_id}`);

    const versionTwoId = newVersion.body?.version_id;
    const versionsAfterV2 = await pool.query(
      'SELECT id, version_number, processing_status FROM asset_versions WHERE asset_id = $1 ORDER BY version_number',
      [assetId]
    );
    check('el asset tiene dos versiones', versionsAfterV2.rowCount === 2);
    check('la primera version sigue ready',
      versionsAfterV2.rows[0]?.id === versionId && versionsAfterV2.rows[0]?.processing_status === 'ready');
    check('la nueva version es numero 2 y empieza uploading',
      versionsAfterV2.rows[1]?.id === versionTwoId &&
      versionsAfterV2.rows[1]?.version_number === 2 &&
      versionsAfterV2.rows[1]?.processing_status === 'uploading');
    const assetStillOne = await pool.query('SELECT name FROM assets WHERE id = $1', [assetId]);
    check('no se creo otro asset ni se cambio su nombre',
      assetStillOne.rowCount === 1 && assetStillOne.rows[0]?.name === 'Video de prueba');

    const v2Files = [
      { path: '720p/seg_000.ts', size_bytes: 20 },
      { path: '720p/playlist.m3u8', size_bytes: 20 },
      { path: 'thumbnail.jpg', size_bytes: 20 },
      { path: 'master.m3u8', size_bytes: 20 }
    ];
    const v2Signed = await call('POST', '/hls-ingest/presign-batch', {
      token: editorToken,
      body: { version_id: versionTwoId, files: v2Files }
    });
    check('la version 2 acepta firmas', v2Signed.status === 200);
    let v2Bytes = 0;
    let v2UploadsOk = true;
    for (const target of v2Signed.body?.targets || []) {
      const payload = Buffer.from(`v2 ${target.path}`);
      v2Bytes += payload.length;
      if (await putSigned(target.url, target.content_type, payload) !== 200) v2UploadsOk = false;
    }
    check('todos los archivos de la version 2 se subieron', v2UploadsOk);
    const v2Complete = await call('POST', '/hls-ingest/complete', {
      token: editorToken,
      body: { version_id: versionTwoId, uploaded_bytes: v2Bytes }
    });
    check('la version 2 completa como ready',
      v2Complete.status === 200 && v2Complete.body?.status === 'ready');
    const v2Media = await pool.query('SELECT * FROM media_files WHERE version_id = $1', [versionTwoId]);
    check('la version 2 guarda su propio prefijo y portada',
      v2Media.rows[0]?.s3_key_processed === newVersion.body?.s3_prefix &&
      v2Media.rows[0]?.s3_key_thumbnail === `${newVersion.body?.s3_prefix}/thumbnail.jpg`);

    const versionCountBeforeDenied = await pool.query(
      'SELECT count(*)::int AS n FROM asset_versions WHERE asset_id = $1', [assetId]);
    const reviewerVersion = await call('POST', `/hls-ingest/assets/${assetId}/versions`, {
      token: accessToken(ids.reviewer), body: versionBody
    });
    check('reviewer no puede crear una version', reviewerVersion.status === 403);
    const outsiderVersion = await call('POST', `/hls-ingest/assets/${assetId}/versions`, {
      token: accessToken(ids.outsider), body: versionBody
    });
    check('usuario ajeno no puede crear una version', outsiderVersion.status === 403);
    const wrongProjectVersion = await call('POST', `/hls-ingest/assets/${assetId}/versions`, {
      token: editorToken, body: { ...versionBody, project_id: ids.otherProject }
    });
    check('project_id que no corresponde al asset se rechaza', wrongProjectVersion.status === 400);
    const missingAssetVersion = await call('POST', `/hls-ingest/assets/${randomUUID()}/versions`, {
      token: editorToken, body: versionBody
    });
    check('asset inexistente devuelve 404', missingAssetVersion.status === 404);
    const countAfterDenied = await pool.query(
      'SELECT count(*)::int AS n FROM asset_versions WHERE asset_id = $1', [assetId]);
    check('los intentos rechazados no dejaron versiones huerfanas',
      countAfterDenied.rows[0].n === versionCountBeforeDenied.rows[0].n);

    const concurrent = await Promise.all([
      call('POST', `/hls-ingest/assets/${assetId}/versions`, { token: editorToken, body: versionBody }),
      call('POST', `/hls-ingest/assets/${assetId}/versions`, { token: editorToken, body: versionBody })
    ]);
    check('dos nuevas versiones concurrentes responden 200', concurrent.every((item) => item.status === 200));
    const concurrentRows = await pool.query(
      'SELECT version_number FROM asset_versions WHERE id = ANY($1::uuid[]) ORDER BY version_number',
      [concurrent.map((item) => item.body?.version_id)]
    );
    check('la concurrencia asigna numeros correlativos unicos',
      concurrentRows.rows.map((row) => row.version_number).join(',') === '3,4');
    for (const item of concurrent) {
      await call('POST', '/hls-ingest/abort', {
        token: editorToken, body: { version_id: item.body?.version_id }
      });
    }
    const parentAfterVersionAbort = await pool.query(
      'SELECT deleted_at FROM assets WHERE id = $1', [assetId]);
    check('abortar nuevas versiones conserva el asset publicado',
      parentAfterVersionAbort.rows[0]?.deleted_at == null);

    await pool.query('UPDATE assets SET deleted_at = now() WHERE id = $1', [assetId]);
    const deletedAssetVersion = await call('POST', `/hls-ingest/assets/${assetId}/versions`, {
      token: editorToken, body: versionBody
    });
    check('asset en papelera no acepta nuevas versiones', deletedAssetVersion.status === 404);
    await pool.query('UPDATE assets SET deleted_at = NULL WHERE id = $1', [assetId]);

    // ---------------------------------------------------------------
    section('Una version cerrada ya no acepta escrituras');

    const afterComplete = await call('POST', '/hls-ingest/presign-batch', {
      token: editorToken,
      body: { version_id: versionId, files: [{ path: 'master.m3u8', size_bytes: 10 }] }
    });
    check('firmar sobre una version ya completa devuelve 409', afterComplete.status === 409);
    check('el mensaje lo explica', afterComplete.body?.detail === 'Upload is no longer open');

    const doubleComplete = await call('POST', '/hls-ingest/complete', {
      token: editorToken,
      body: { version_id: versionId, uploaded_bytes: 1 }
    });
    check('completar dos veces devuelve 409', doubleComplete.status === 409);

    const abortCompleted = await call('POST', '/hls-ingest/abort', {
      token: editorToken,
      body: { version_id: versionId }
    });
    check('abortar una version completa devuelve 409', abortCompleted.status === 409);

    const untouched = await pool.query(
      'SELECT processing_status FROM asset_versions WHERE id = $1', [versionId]);
    check('la version publicada no se degrado a failed',
      untouched.rows[0]?.processing_status === 'ready');

    // ---------------------------------------------------------------
    section('abort sobre una subida en curso');

    const second = await call('POST', '/hls-ingest/initiate', {
      token: editorToken,
      body: { ...validBody, asset_name: 'Segundo video' }
    });
    check('segundo initiate responde 200', second.status === 200);
    const secondVersion = second.body?.version_id;

    const aborted = await call('POST', '/hls-ingest/abort', {
      token: editorToken,
      body: { version_id: secondVersion }
    });
    check('abort responde 204', aborted.status === 204);
    check('abort no devuelve cuerpo', aborted.body === null);

    const failedRow = await pool.query(
      'SELECT processing_status FROM asset_versions WHERE id = $1', [secondVersion]);
    check('la version abortada quedo en failed',
      failedRow.rows[0]?.processing_status === 'failed');
    const abortedAsset = await pool.query(
      'SELECT deleted_at FROM assets WHERE id = $1', [second.body?.asset_id]);
    check('abortar la primera version retira el asset fantasma del conteo',
      Boolean(abortedAsset.rows[0]?.deleted_at));

    const afterAbort = await call('POST', '/hls-ingest/presign-batch', {
      token: editorToken,
      body: { version_id: secondVersion, files: [{ path: 'master.m3u8', size_bytes: 10 }] }
    });
    check('una version abortada no acepta mas firmas', afterAbort.status === 404);

    const historical = await call('POST', '/hls-ingest/initiate', {
      token: editorToken,
      body: { ...validBody, asset_name: 'Fallo histórico' }
    });
    await pool.query(
      `UPDATE asset_versions SET processing_status = 'failed' WHERE id = $1`,
      [historical.body?.version_id]
    );
    const repaired = await db.repairFailedInitialAssets();
    const repairedAsset = await pool.query(
      'SELECT deleted_at FROM assets WHERE id = $1', [historical.body?.asset_id]);
    check('la reparación retira assets iniciales fallidos históricos',
      repaired >= 1 && Boolean(repairedAsset.rows[0]?.deleted_at));

    // ---------------------------------------------------------------
    section('Aislamiento entre subidas');

    const third = await call('POST', '/hls-ingest/initiate', {
      token: editorToken,
      body: { ...validBody, asset_name: 'Tercer video' }
    });
    const thirdPrefix = third.body?.s3_prefix;
    check('cada initiate genera un prefijo distinto', thirdPrefix !== prefix);

    const thirdSigned = await call('POST', '/hls-ingest/presign-batch', {
      token: editorToken,
      body: { version_id: third.body?.version_id, files: [{ path: 'master.m3u8', size_bytes: 10 }] }
    });
    const thirdUrl = thirdSigned.body?.targets?.[0]?.url || '';
    check('las URLs de la nueva subida no tocan el prefijo de la anterior',
      !decodeURIComponent(new URL(thirdUrl).pathname).includes(prefix));

    // ---------------------------------------------------------------
    section('Carpeta valida y proyecto donde el owner sube');

    const withFolder = await call('POST', '/hls-ingest/initiate', {
      token: accessToken(ids.owner),
      body: { ...validBody, asset_name: 'En carpeta', folder_id: ids.folder }
    });
    check('un owner tambien puede subir', withFolder.status === 200);

    const folderAsset = await pool.query(
      'SELECT folder_id FROM assets WHERE id = $1', [withFolder.body?.asset_id]);
    check('el asset quedo dentro de la carpeta indicada',
      folderAsset.rows[0]?.folder_id === ids.folder);

    section('Publicaciones independientes y búsqueda');

    const anonymousSearch = await call('GET', '/hls-ingest/search?q=Video');
    check('la búsqueda global requiere autenticación', anonymousSearch.status === 401);

    const sameRoot = await call('POST', '/hls-ingest/initiate', {
      token: editorToken,
      body: { ...validBody, asset_name: '  VIDEO DE PRUEBA.mp4  ' }
    });
    check('el mismo nombre normalizado crea una publicación independiente', sameRoot.status === 200
      && sameRoot.body?.asset_id !== assetId);

    const sameNameOtherFolder = await call('POST', '/hls-ingest/initiate', {
      token: accessToken(ids.owner),
      body: { ...validBody, asset_name: validBody.asset_name, folder_id: ids.folder }
    });
    check('el mismo nombre en otra carpeta está permitido', sameNameOtherFolder.status === 200);

    const concurrentBody = { ...validBody, asset_name: 'Nombre concurrente' };
    const concurrentCreates = await Promise.all([
      call('POST', '/hls-ingest/initiate', { token: editorToken, body: concurrentBody }),
      call('POST', '/hls-ingest/initiate', { token: editorToken, body: concurrentBody })
    ]);
    check('dos altas concurrentes crean publicaciones independientes',
      concurrentCreates.every((response) => response.status === 200)
      && concurrentCreates[0].body?.asset_id !== concurrentCreates[1].body?.asset_id);

    const search = await call('GET', '/hls-ingest/search?q=Video', { token: editorToken });
    check('la búsqueda autenticada responde 200', search.status === 200);
    check('la búsqueda devuelve recursos accesibles', Array.isArray(search.body?.results)
      && search.body.results.some((result) => result.kind === 'video' && result.id === assetId));

    // ---------------------------------------------------------------
    section('Borrado definitivo del bucket');

    // Se prepara un video completo y otro vecino para comprobar que el borrado
    // se detiene exactamente en el prefijo del asset pedido.
    const purgeTarget = await call('POST', '/hls-ingest/initiate', {
      token: editorToken, body: { ...validBody, asset_name: 'Para borrar' }
    });
    const purgeAssetId = purgeTarget.body?.asset_id;
    const purgePrefix = purgeTarget.body?.s3_prefix;
    const neighbour = await call('POST', '/hls-ingest/initiate', {
      token: editorToken, body: { ...validBody, asset_name: 'Vecino intacto' }
    });
    const neighbourPrefix = neighbour.body?.s3_prefix;

    const seedObject = (key) => fake.objects.set(key, { body: Buffer.from('x'), contentType: null });
    // Más de un lote para ejercitar la paginación real de ListObjectsV2.
    const purgeKeys = [`${purgePrefix}/master.m3u8`, `${purgePrefix}/thumbnail.jpg`];
    for (let index = 0; index < 1200; index += 1) purgeKeys.push(`${purgePrefix}/v0/seg${index}.ts`);
    purgeKeys.forEach(seedObject);
    seedObject(`${neighbourPrefix}/master.m3u8`);

    await pool.query(
      `UPDATE media_files SET s3_key_processed = $2, s3_key_thumbnail = $3 WHERE version_id = $1`,
      [purgeTarget.body?.version_id, purgePrefix, `${purgePrefix}/thumbnail.jpg`]
    );
    await pool.query(
      `UPDATE asset_versions SET processing_status = 'ready' WHERE id = $1`,
      [purgeTarget.body?.version_id]
    );

    const purgeAnonymous = await call('POST', `/hls-ingest/assets/${purgeAssetId}/purge`, {});
    check('el borrado definitivo exige autenticación', purgeAnonymous.status === 401);

    const purgeActive = await call('POST', `/hls-ingest/assets/${purgeAssetId}/purge`, {
      token: editorToken
    });
    check('un video vivo no se puede borrar definitivamente', purgeActive.status === 409);
    check('un video vivo conserva sus objetos', fake.has(`${purgePrefix}/master.m3u8`));

    await pool.query('UPDATE assets SET deleted_at = now() WHERE id = $1', [purgeAssetId]);

    const purgeOutsider = await call('POST', `/hls-ingest/assets/${purgeAssetId}/purge`, {
      token: accessToken(ids.outsider)
    });
    check('un ajeno al proyecto no puede borrar definitivamente', purgeOutsider.status === 403);

    const purgeReviewer = await call('POST', `/hls-ingest/assets/${purgeAssetId}/purge`, {
      token: accessToken(ids.reviewer)
    });
    check('un reviewer no puede borrar definitivamente', purgeReviewer.status === 403);
    check('los intentos rechazados no borran nada',
      fake.has(`${purgePrefix}/v0/seg0.ts`) && fake.objects.size >= purgeKeys.length);

    const purgeMissing = await call('POST', `/hls-ingest/assets/${randomUUID()}/purge`, {
      token: editorToken
    });
    check('borrar un asset inexistente devuelve 404', purgeMissing.status === 404);

    // Una clave apuntando a otro asset debe abortar el borrado por completo.
    await pool.query(
      `UPDATE media_files SET s3_key_thumbnail = $2 WHERE version_id = $1`,
      [purgeTarget.body?.version_id, `${neighbourPrefix}/thumbnail.jpg`]
    );
    const purgeForeign = await call('POST', `/hls-ingest/assets/${purgeAssetId}/purge`, {
      token: editorToken
    });
    check('una clave ajena aborta el borrado', purgeForeign.status === 409);
    check('tras abortar no se borró ningún objeto', fake.has(`${purgePrefix}/master.m3u8`)
      && fake.has(`${purgePrefix}/v0/seg1199.ts`));
    await pool.query(
      `UPDATE media_files SET s3_key_thumbnail = $2 WHERE version_id = $1`,
      [purgeTarget.body?.version_id, `${purgePrefix}/thumbnail.jpg`]
    );

    const purged = await call('POST', `/hls-ingest/assets/${purgeAssetId}/purge`, {
      token: editorToken
    });
    check('el borrado definitivo responde 200', purged.status === 200);
    check('el borrado informa todos los objetos eliminados',
      purged.body?.deleted_objects === purgeKeys.length, `borró ${purged.body?.deleted_objects}`);
    check('el bucket ya no conserva ninguna clave del video',
      purgeKeys.every((key) => !fake.has(key)));
    check('el video vecino queda intacto', fake.has(`${neighbourPrefix}/master.m3u8`));

    const purgedRow = await pool.query(
      'SELECT deleted_at FROM assets WHERE id = $1', [purgeAssetId]);
    const purgedCutoff = await pool.query(
      `SELECT count(*)::int AS n FROM assets
       WHERE id = $1 AND deleted_at < now() - interval '300 days'`, [purgeAssetId]);
    check('el asset queda marcado para el recolector',
      Boolean(purgedRow.rows[0]?.deleted_at) && purgedCutoff.rows[0]?.n === 1);

    const purgedVersions = await pool.query(
      `SELECT count(*)::int AS n FROM asset_versions
       WHERE asset_id = $1 AND deleted_at IS NOT NULL`, [purgeAssetId]);
    check('las versiones también quedan marcadas', purgedVersions.rows[0]?.n === 1);
    const trashStateAfterAssetPurge = await call('GET', '/hls-ingest/projects/trash', {
      token: editorToken
    });
    check('el estado global excluye el video purgado de futuros refrescos',
      trashStateAfterAssetPurge.body?.purged_asset_ids?.includes(purgeAssetId));

    // ---------------------------------------------------------------
    section('Papelera y borrado definitivo de proyectos');

    const deletedProjectId = randomUUID();
    const posterKey = `branding/projects/${randomUUID()}.jpg`;
    await pool.query(
      `INSERT INTO projects (id, name, created_by, poster_s3_key, deleted_at)
       VALUES ($1, 'Proyecto eliminado', $2, $3, now())`,
      [deletedProjectId, ids.owner, posterKey]
    );
    await pool.query(
      `INSERT INTO project_members (id, project_id, user_id, role)
       VALUES ($1, $2, $3, 'owner')`,
      [randomUUID(), deletedProjectId, ids.owner]
    );
    const projectAssetId = randomUUID();
    const projectVersionId = randomUUID();
    const projectPrefix = `processed/${deletedProjectId}/${projectAssetId}/${projectVersionId}`;
    const rawKey = `raw/${deletedProjectId}/${projectAssetId}/original.mp4`;
    await pool.query(
      `INSERT INTO assets (id, project_id, name, asset_type, created_by, deleted_at)
       VALUES ($1, $2, 'Video del proyecto', 'video', $3, now())`,
      [projectAssetId, deletedProjectId, ids.owner]
    );
    await pool.query(
      `INSERT INTO asset_versions (id, asset_id, version_number, processing_status, created_by, deleted_at)
       VALUES ($1, $2, 1, 'ready', $3, now())`,
      [projectVersionId, projectAssetId, ids.owner]
    );
    await pool.query(
      `INSERT INTO media_files
        (id, version_id, file_type, original_filename, mime_type, file_size_bytes,
         s3_key_raw, s3_key_processed, s3_key_thumbnail)
       VALUES ($1, $2, 'video', 'video.mp4', 'application/vnd.apple.mpegurl', 1, $3, $4, $5)`,
      [randomUUID(), projectVersionId, rawKey, `${projectPrefix}/master.m3u8`, `${projectPrefix}/thumbnail.jpg`]
    );
    for (const key of [rawKey, `${projectPrefix}/master.m3u8`, `${projectPrefix}/v0/seg0.ts`, posterKey]) seedObject(key);

    const deletedList = await call('GET', '/hls-ingest/projects/trash', { token: accessToken(ids.owner) });
    check('la papelera global lista proyectos eliminados del propietario', deletedList.status === 200
      && deletedList.body?.projects?.some((project) => project.id === deletedProjectId));
    const deletedListEditor = await call('GET', '/hls-ingest/projects/trash', { token: editorToken });
    check('un editor no ve proyectos eliminados que no posee', deletedListEditor.status === 200
      && !deletedListEditor.body?.projects?.some((project) => project.id === deletedProjectId));

    const restoredProject = await call('POST', `/hls-ingest/projects/${deletedProjectId}/restore`, {
      token: accessToken(ids.owner)
    });
    check('el propietario puede restaurar el proyecto', restoredProject.status === 200);
    const restoredRow = await pool.query('SELECT deleted_at FROM projects WHERE id = $1', [deletedProjectId]);
    check('restaurar limpia deleted_at', restoredRow.rows[0]?.deleted_at === null);
    check('restaurar conserva todos los objetos', fake.has(`${projectPrefix}/master.m3u8`) && fake.has(rawKey));

    await pool.query('UPDATE projects SET deleted_at = now() WHERE id = $1', [deletedProjectId]);
    const purgeProjectEditor = await call('POST', `/hls-ingest/projects/${deletedProjectId}/purge`, {
      token: editorToken
    });
    check('un editor no puede purgar el proyecto', purgeProjectEditor.status === 403);
    check('el intento sin rol owner no toca R2', fake.has(`${projectPrefix}/v0/seg0.ts`));

    const purgedProject = await call('POST', `/hls-ingest/projects/${deletedProjectId}/purge`, {
      token: accessToken(ids.owner)
    });
    check('el propietario puede purgar el proyecto', purgedProject.status === 200);
    check('la purga elimina HLS, raw y poster',
      !fake.has(`${projectPrefix}/master.m3u8`) && !fake.has(`${projectPrefix}/v0/seg0.ts`)
      && !fake.has(rawKey) && !fake.has(posterKey));
    check('la purga no toca el proyecto vecino', fake.has(`${neighbourPrefix}/master.m3u8`));
    const purgedProjectCutoff = await pool.query(
      `SELECT count(*)::int AS n FROM projects
        WHERE id = $1 AND deleted_at < now() - interval '300 days'`, [deletedProjectId]);
    check('el proyecto queda listo para el recolector', purgedProjectCutoff.rows[0]?.n === 1);
    const listAfterProjectPurge = await call('GET', '/hls-ingest/projects/trash', {
      token: accessToken(ids.owner)
    });
    check('un proyecto purgado desaparece de la papelera inmediatamente',
      !listAfterProjectPurge.body?.projects?.some((project) => project.id === deletedProjectId));
    const restorePurgedProject = await call('POST', `/hls-ingest/projects/${deletedProjectId}/restore`, {
      token: accessToken(ids.owner)
    });
    check('un proyecto purgado ya no se puede restaurar', restorePurgedProject.status === 404);

    // ---------------------------------------------------------------
    section('Borrado definitivo de carpetas');

    // Carpeta con una subcarpeta dentro: lo que hay en el segundo nivel tiene
    // que irse tambien, porque si no se queda pagando almacenamiento sin
    // aparecer en ninguna pantalla.
    const trashedFolderId = randomUUID();
    const trashedSubfolderId = randomUUID();
    await pool.query(
      `INSERT INTO folders (id, project_id, name, created_by, deleted_at)
       VALUES ($1, $2, 'Carpeta borrada', $3, now()),
              ($4, $2, 'Subcarpeta borrada', $3, now())`,
      [trashedFolderId, ids.project, ids.owner, trashedSubfolderId]
    );
    await pool.query('UPDATE folders SET parent_id = $1 WHERE id = $2',
      [trashedFolderId, trashedSubfolderId]);

    /** Video completo dentro de una carpeta, con sus claves en el bucket. */
    const seedFolderAsset = async (folderId, name) => {
      const assetId = randomUUID();
      const versionId = randomUUID();
      const prefix = `processed/${ids.project}/${assetId}/${versionId}`;
      await pool.query(
        `INSERT INTO assets (id, project_id, folder_id, name, asset_type, created_by, deleted_at)
         VALUES ($1, $2, $3, $4, 'video', $5, now())`,
        [assetId, ids.project, folderId, name, ids.owner]
      );
      await pool.query(
        `INSERT INTO asset_versions (id, asset_id, version_number, processing_status, created_by, deleted_at)
         VALUES ($1, $2, 1, 'ready', $3, now())`,
        [versionId, assetId, ids.owner]
      );
      await pool.query(
        `INSERT INTO media_files
          (id, version_id, file_type, original_filename, mime_type, file_size_bytes,
           s3_key_raw, s3_key_processed, s3_key_thumbnail)
         VALUES ($1, $2, 'video', 'video.mp4', 'application/vnd.apple.mpegurl', 1, $3, $3, $4)`,
        [randomUUID(), versionId, `${prefix}/master.m3u8`, `${prefix}/thumbnail.jpg`]
      );
      const keys = [`${prefix}/master.m3u8`, `${prefix}/thumbnail.jpg`, `${prefix}/v0/seg0.ts`];
      keys.forEach(seedObject);
      return { assetId, versionId, prefix, keys };
    };

    const trashedAsset = await seedFolderAsset(trashedFolderId, 'Video en carpeta');
    const trashedSubAsset = await seedFolderAsset(trashedSubfolderId, 'Video en subcarpeta');
    const folderKeys = [...trashedAsset.keys, ...trashedSubAsset.keys];

    const folderAnonymous = await call('POST', `/hls-ingest/folders/${trashedFolderId}/purge`, {});
    check('borrar una carpeta definitivamente exige autenticación', folderAnonymous.status === 401);

    const folderAlive = await call('POST', `/hls-ingest/folders/${ids.folder}/purge`, {
      token: editorToken
    });
    check('una carpeta que no está en la papelera no se puede purgar', folderAlive.status === 404);

    const folderMissing = await call('POST', `/hls-ingest/folders/${randomUUID()}/purge`, {
      token: editorToken
    });
    check('purgar una carpeta inexistente devuelve 404', folderMissing.status === 404);

    const folderOutsider = await call('POST', `/hls-ingest/folders/${trashedFolderId}/purge`, {
      token: accessToken(ids.outsider)
    });
    check('un ajeno al proyecto no puede purgar la carpeta', folderOutsider.status === 403);

    const folderReviewer = await call('POST', `/hls-ingest/folders/${trashedFolderId}/purge`, {
      token: accessToken(ids.reviewer)
    });
    check('un reviewer no puede purgar la carpeta', folderReviewer.status === 403);
    check('los intentos rechazados no borran nada de la carpeta',
      folderKeys.every((key) => fake.has(key)));

    await pool.query(
      `UPDATE asset_versions SET processing_status = 'uploading' WHERE id = $1`,
      [trashedSubAsset.versionId]
    );
    const folderUploading = await call('POST', `/hls-ingest/folders/${trashedFolderId}/purge`, {
      token: editorToken
    });
    check('una carpeta con una subida en curso no se purga', folderUploading.status === 409);
    check('la subida en curso conserva sus objetos', folderKeys.every((key) => fake.has(key)));
    await pool.query(
      `UPDATE asset_versions SET processing_status = 'ready' WHERE id = $1`,
      [trashedSubAsset.versionId]
    );

    // Una clave que apunta a otro asset tiene que abortar el lote completo,
    // incluso estando en el ultimo video de la subcarpeta.
    await pool.query(
      'UPDATE media_files SET s3_key_thumbnail = $2 WHERE version_id = $1',
      [trashedSubAsset.versionId, `${neighbourPrefix}/thumbnail.jpg`]
    );
    const folderForeign = await call('POST', `/hls-ingest/folders/${trashedFolderId}/purge`, {
      token: editorToken
    });
    check('una clave ajena aborta la purga de la carpeta', folderForeign.status === 409);
    check('tras abortar la carpeta conserva todos sus objetos',
      folderKeys.every((key) => fake.has(key)));
    await pool.query(
      'UPDATE media_files SET s3_key_thumbnail = $2 WHERE version_id = $1',
      [trashedSubAsset.versionId, `${trashedSubAsset.prefix}/thumbnail.jpg`]
    );

    const folderPurged = await call('POST', `/hls-ingest/folders/${trashedFolderId}/purge`, {
      token: editorToken
    });
    check('la purga de la carpeta responde 200', folderPurged.status === 200,
      JSON.stringify(folderPurged.body));
    check('la purga informa los videos borrados', folderPurged.body?.deleted_assets === 2,
      `informó ${folderPurged.body?.deleted_assets}`);
    check('la purga informa todos los objetos eliminados',
      folderPurged.body?.deleted_objects === folderKeys.length,
      `borró ${folderPurged.body?.deleted_objects}`);
    check('el bucket ya no conserva los videos de la carpeta',
      folderKeys.every((key) => !fake.has(key)));
    check('los videos de la subcarpeta también se fueron',
      trashedSubAsset.keys.every((key) => !fake.has(key)));
    check('la purga de la carpeta no toca el video vecino',
      fake.has(`${neighbourPrefix}/master.m3u8`));

    const folderCutoff = await pool.query(
      `SELECT count(*)::int AS n FROM folders
        WHERE id = ANY($1::uuid[]) AND deleted_at < now() - interval '300 days'`,
      [[trashedFolderId, trashedSubfolderId]]
    );
    check('la carpeta y su subcarpeta quedan listas para el recolector',
      folderCutoff.rows[0]?.n === 2, `marcadas ${folderCutoff.rows[0]?.n}`);

    const folderAssetsCutoff = await pool.query(
      `SELECT count(*)::int AS n FROM assets
        WHERE id = ANY($1::uuid[]) AND deleted_at < now() - interval '300 days'`,
      [[trashedAsset.assetId, trashedSubAsset.assetId]]
    );
    check('los videos de dentro quedan listos para el recolector',
      folderAssetsCutoff.rows[0]?.n === 2);

    const folderRepeat = await call('POST', `/hls-ingest/folders/${trashedFolderId}/purge`, {
      token: editorToken
    });
    check('repetir la purga no vuelve a borrar nada', folderRepeat.status === 200
      && folderRepeat.body?.deleted_objects === 0);

    // FreeFrame sigue listando la carpeta purgada hasta que pase su recolector,
    // asi que la aplicacion necesita esta lista para dejar de mostrarla. Sin
    // ella la carpeta reaparecia al recargar aunque sus archivos ya no existan.
    const trashAfterFolderPurge = await call('GET', '/hls-ingest/projects/trash', {
      token: accessToken(ids.owner)
    });
    check('la papelera responde con las carpetas purgadas',
      Array.isArray(trashAfterFolderPurge.body?.purged_folder_ids));
    check('la carpeta purgada se informa para que la aplicación la oculte',
      trashAfterFolderPurge.body?.purged_folder_ids?.includes(trashedFolderId));
    check('la subcarpeta purgada también se informa',
      trashAfterFolderPurge.body?.purged_folder_ids?.includes(trashedSubfolderId));
    check('una carpeta viva no se informa como purgada',
      !trashAfterFolderPurge.body?.purged_folder_ids?.includes(ids.folder));
    check('la lista de carpetas purgadas no se filtra a otros proyectos',
      !trashAfterFolderPurge.body?.purged_folder_ids?.includes(ids.otherFolder));

    const trashFolderOutsider = await call('GET', '/hls-ingest/projects/trash', {
      token: accessToken(ids.outsider)
    });
    check('un ajeno no ve las carpetas purgadas del proyecto',
      !trashFolderOutsider.body?.purged_folder_ids?.includes(trashedFolderId));

    // ---------------------------------------------------------------
    section('Barrido de objetos huérfanos');

    // Video vivo: su version esta registrada, asi que sus objetos nunca pueden
    // considerarse sueltos por mucho que el barrido pase por encima.
    const liveAssetId = randomUUID();
    const liveVersionId = randomUUID();
    const livePrefix = `processed/${ids.project}/${liveAssetId}/${liveVersionId}`;
    await pool.query(
      `INSERT INTO assets (id, project_id, name, asset_type, created_by)
       VALUES ($1, $2, 'Video vivo', 'video', $3)`,
      [liveAssetId, ids.project, ids.owner]
    );
    await pool.query(
      `INSERT INTO asset_versions (id, asset_id, version_number, processing_status, created_by)
       VALUES ($1, $2, 1, 'ready', $3)`,
      [liveVersionId, liveAssetId, ids.owner]
    );
    seedObject(`${livePrefix}/master.m3u8`);

    // Restos de una subida cortada: nadie registro nunca esta version.
    const orphanVersionId = randomUUID();
    const orphanPrefix = `processed/${ids.project}/${randomUUID()}/${orphanVersionId}`;
    const orphanKeys = [`${orphanPrefix}/master.m3u8`, `${orphanPrefix}/v0/seg0.ts`];
    orphanKeys.forEach(seedObject);

    // Recien escrito: puede ser una subida en curso, no se toca.
    const recentKey = `processed/${ids.project}/${randomUUID()}/${randomUUID()}/master.m3u8`;
    fake.objects.set(recentKey, {
      body: Buffer.from('x'), contentType: null, lastModified: new Date()
    });

    // Forma desconocida: se reporta, pero jamas se borra.
    const strangeKey = `processed/${ids.project}/suelto.ts`;
    seedObject(strangeKey);

    /**
     * Version registrada con el estado que se quiera, para probar cada fila de
     * la tabla de criterios del barrido.
     *
     * El punto de todo esto: una subida cortada DEJA su fila en la base, asi que
     * no basta con mirar si la version existe. Hay que mirar en que estado esta.
     */
    const seedVersion = async (options) => {
      const assetId = randomUUID();
      const versionId = randomUUID();
      const prefix = `processed/${ids.project}/${assetId}/${versionId}`;
      await pool.query(
        `INSERT INTO assets (id, project_id, name, asset_type, created_by, deleted_at)
         VALUES ($1, $2, $3, 'video', $4, $5)`,
        [assetId, ids.project, options.name, ids.owner, options.assetDeleted ? new Date() : null]
      );
      await pool.query(
        `INSERT INTO asset_versions
           (id, asset_id, version_number, processing_status, created_by, last_activity_at, deleted_at)
         VALUES ($1, $2, 1, $3, $4, $5, $6)`,
        [
          versionId, assetId, options.status, ids.owner,
          options.lastActivityAt === undefined ? null : options.lastActivityAt,
          options.versionDeleted ? new Date() : null
        ]
      );
      const key = `${prefix}/master.m3u8`;
      seedObject(key);
      return { assetId, versionId, prefix, key };
    };

    const hoursAgo = (hours) => new Date(Date.now() - hours * 3600 * 1000);

    // SE BARREN: fragmentos de subidas que nunca llegaron a ser un video.
    const abortedUpload = await seedVersion({
      name: 'Subida cancelada', status: 'failed', lastActivityAt: hoursAgo(48)
    });
    const staleUpload = await seedVersion({
      name: 'Subida interrumpida', status: 'uploading', lastActivityAt: hoursAgo(48)
    });

    // NO SE BARREN: cosas que el usuario ve y puede borrar por su cuenta.
    const activeUpload = await seedVersion({
      name: 'Subida en curso', status: 'uploading', lastActivityAt: hoursAgo(1)
    });
    const processingVersion = await seedVersion({
      name: 'Video procesándose', status: 'processing', lastActivityAt: hoursAgo(48)
    });
    // Este es el cruce que hay que evitar: un video en la papelera tiene su
    // propio boton de "Eliminar definitivamente", y el barrido no debe opinar.
    const trashedReady = await seedVersion({
      name: 'Video en la papelera', status: 'ready', assetDeleted: true, lastActivityAt: hoursAgo(48)
    });
    const trashedFailed = await seedVersion({
      name: 'Subida fallida en la papelera', status: 'failed', assetDeleted: true,
      lastActivityAt: hoursAgo(48)
    });
    const deletedVersion = await seedVersion({
      name: 'Versión reemplazada', status: 'ready', versionDeleted: true, lastActivityAt: hoursAgo(48)
    });

    const scanAnonymous = await call('GET', `/hls-ingest/projects/${ids.project}/orphans`, {});
    check('el barrido exige autenticación', scanAnonymous.status === 401);

    const scanEditor = await call('GET', `/hls-ingest/projects/${ids.project}/orphans`, {
      token: editorToken
    });
    check('un editor no puede barrer el proyecto', scanEditor.status === 403);

    const scanned = await call('GET', `/hls-ingest/projects/${ids.project}/orphans`, {
      token: accessToken(ids.owner)
    });
    check('el barrido responde 200', scanned.status === 200);
    check('el barrido encuentra los restos de la subida cortada',
      orphanKeys.every((key) => scanned.body?.keys?.includes(key)));
    check('el barrido no señala los objetos de un video vivo',
      !scanned.body?.keys?.includes(`${livePrefix}/master.m3u8`));
    check('el barrido respeta el margen de cortesía',
      !scanned.body?.keys?.includes(recentKey) && scanned.body?.recent_skipped >= 1);
    check('una clave de forma desconocida se reporta aparte y no para borrar',
      scanned.body?.unrecognised_keys?.includes(strangeKey)
      && !scanned.body?.keys?.includes(strangeKey));
    check('el barrido informa el espacio que se recupera', scanned.body?.size_bytes > 0);
    check('el barrido informa el margen que aplicó', scanned.body?.min_age_hours === 6);
    check('el escaneo no borra nada por sí solo',
      orphanKeys.every((key) => fake.has(key)) && fake.has(strangeKey));

    // --- Cada fila de la tabla de criterios ---
    const swept = (key) => scanned.body?.keys?.includes(key) === true;

    check('se barre la subida cancelada', swept(abortedUpload.key));
    check('se barre la subida interrumpida sin actividad', swept(staleUpload.key));
    check('NO se barre una subida con actividad reciente', !swept(activeUpload.key));
    check('NO se barre un video que se está procesando', !swept(processingVersion.key));
    check('NO se barre un video que está en la papelera', !swept(trashedReady.key));
    check('NO se barre una subida fallida cuyo video está en la papelera',
      !swept(trashedFailed.key));
    check('NO se barre una versión reemplazada', !swept(deletedVersion.key));

    check('el barrido informa cuántos son de subidas interrumpidas',
      scanned.body?.stale_upload_objects === 1, `informó ${scanned.body?.stale_upload_objects}`);
    check('el barrido informa cuántos son de subidas canceladas',
      scanned.body?.aborted_objects === 1, `informó ${scanned.body?.aborted_objects}`);
    check('el barrido informa cuántos no tienen registro',
      scanned.body?.never_registered_objects === orphanKeys.length,
      `informó ${scanned.body?.never_registered_objects}`);
    check('el desglose suma el total encontrado',
      scanned.body?.stale_upload_objects + scanned.body?.aborted_objects
        + scanned.body?.never_registered_objects === scanned.body?.objects);
    check('el barrido informa cuántos objetos protegió',
      scanned.body?.protected_skipped >= 5, `protegió ${scanned.body?.protected_skipped}`);
    check('el barrido informa el margen de las subidas interrumpidas',
      scanned.body?.stale_upload_hours === 24);

    // Una subida que avanza refresca su actividad en cada lote de firmas, asi
    // que basta con marcarla para que deje de considerarse muerta.
    await pool.query('UPDATE asset_versions SET last_activity_at = now() WHERE id = $1',
      [staleUpload.versionId]);
    const scanAfterTouch = await call('GET', `/hls-ingest/projects/${ids.project}/orphans`, {
      token: accessToken(ids.owner)
    });
    check('marcar actividad rescata la subida del barrido',
      !scanAfterTouch.body?.keys?.includes(staleUpload.key));
    await pool.query('UPDATE asset_versions SET last_activity_at = $2 WHERE id = $1',
      [staleUpload.versionId, hoursAgo(48)]);

    // Una version `uploading` sin ninguna marca de actividad cae de vuelta en su
    // fecha de creacion, que en estas pruebas es de hace un instante.
    await pool.query('UPDATE asset_versions SET last_activity_at = NULL WHERE id = $1',
      [activeUpload.versionId]);
    const scanWithoutActivity = await call('GET', `/hls-ingest/projects/${ids.project}/orphans`, {
      token: accessToken(ids.owner)
    });
    check('sin marca de actividad se respeta la fecha de creación reciente',
      !scanWithoutActivity.body?.keys?.includes(activeUpload.key));

    const purgeOrphansEditor = await call('POST', `/hls-ingest/projects/${ids.project}/orphans`, {
      token: editorToken, body: { keys: orphanKeys }
    });
    check('un editor no puede borrar huérfanos', purgeOrphansEditor.status === 403);
    check('el intento sin rol owner no toca el bucket', fake.has(orphanKeys[0]));

    const purgeOrphansBadBody = await call('POST', `/hls-ingest/projects/${ids.project}/orphans`, {
      token: accessToken(ids.owner), body: { keys: 'todo' }
    });
    check('el borrado de huérfanos exige una lista de claves', purgeOrphansBadBody.status === 422);

    const purgeOrphansEmpty = await call('POST', `/hls-ingest/projects/${ids.project}/orphans`, {
      token: accessToken(ids.owner), body: { keys: [] }
    });
    check('una lista vacía no borra nada', purgeOrphansEmpty.status === 200
      && purgeOrphansEmpty.body?.deleted_objects === 0);

    // Se piden tambien claves que NO son huerfanas: el servidor las descarta en
    // vez de confiar en la lista que llega del cliente.
    const protectedKeys = [
      `${livePrefix}/master.m3u8`, strangeKey, recentKey,
      activeUpload.key, processingVersion.key, trashedReady.key,
      trashedFailed.key, deletedVersion.key
    ];
    const sweepableKeys = [...orphanKeys, abortedUpload.key, staleUpload.key];
    const purgedOrphans = await call('POST', `/hls-ingest/projects/${ids.project}/orphans`, {
      token: accessToken(ids.owner),
      body: { keys: [...sweepableKeys, ...protectedKeys] }
    });
    check('el borrado de huérfanos responde 200', purgedOrphans.status === 200);
    check('solo se borran los objetos realmente sueltos',
      purgedOrphans.body?.deleted_objects === sweepableKeys.length,
      `borró ${purgedOrphans.body?.deleted_objects}`);
    check('las claves que no eran huérfanas se informan como ignoradas',
      purgedOrphans.body?.skipped_objects === protectedKeys.length,
      `ignoró ${purgedOrphans.body?.skipped_objects}`);
    check('los restos de la subida cortada desaparecen del bucket',
      orphanKeys.every((key) => !fake.has(key)));
    check('la subida cancelada libera su espacio', !fake.has(abortedUpload.key));
    check('la subida interrumpida libera su espacio', !fake.has(staleUpload.key));
    check('el video vivo conserva sus objetos', fake.has(`${livePrefix}/master.m3u8`));
    check('la clave de forma desconocida sigue intacta', fake.has(strangeKey));
    check('la subida reciente sigue intacta', fake.has(recentKey));
    check('pedir explícitamente un video de la papelera no lo borra',
      fake.has(trashedReady.key) && fake.has(trashedFailed.key));
    check('pedir explícitamente una subida en curso no la borra', fake.has(activeUpload.key));
    check('pedir explícitamente un video procesándose no lo borra',
      fake.has(processingVersion.key));
    check('pedir explícitamente una versión reemplazada no la borra',
      fake.has(deletedVersion.key));
    check('el barrido informa el espacio liberado', purgedOrphans.body?.size_bytes > 0);

    const scanAfterPurge = await call('GET', `/hls-ingest/projects/${ids.project}/orphans`, {
      token: accessToken(ids.owner)
    });
    check('tras el barrido ya no quedan huérfanos que borrar',
      scanAfterPurge.body?.objects === 0, `quedan ${scanAfterPurge.body?.objects}`);

    const orphansWrongMethod = await call('DELETE', `/hls-ingest/projects/${ids.project}/orphans`, {
      token: accessToken(ids.owner)
    });
    check('el barrido solo acepta los métodos previstos', orphansWrongMethod.status === 404);

    // ---------------------------------------------------------------
    section('Robustez del servidor');

    const badJson = await fetch(`${baseUrl}/hls-ingest/initiate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${editorToken}` },
      body: '{ esto no es json'
    });
    check('JSON malformado devuelve 400', badJson.status === 400);

    const getOnPost = await call('GET', '/hls-ingest/initiate');
    check('GET sobre una ruta POST devuelve 404', getOnPost.status === 404);

    const trailingSlash = await call('GET', '/health/');
    check('la barra final no rompe el ruteo', trailingSlash.status === 200);

    const finalAssets = await pool.query('SELECT count(*)::int AS n FROM assets');
    check('la cantidad de assets creados es la esperada', finalAssets.rows[0].n === 22,
      `hay ${finalAssets.rows[0].n}`);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.close().catch(() => {});
    await fake.stop();
    pg.stop();
  }

  console.log(`\n${'='.repeat(50)}`);
  console.log(`PASS: ${pass}   FAIL: ${fail}`);
  console.log('='.repeat(50));
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('\nEl test se cayo:', error);
  process.exit(1);
});
