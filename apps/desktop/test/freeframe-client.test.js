'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const apiPath = require.resolve('../dist/main/features/freeframe/api');
const sessionPath = require.resolve('../dist/main/features/freeframe/session');
const uploaderPath = require.resolve('../dist/main/features/freeframe/uploader');
const autoSharePath = require.resolve('../dist/main/features/freeframe/auto-share');
const thumbnailPath = require.resolve('../dist/main/features/freeframe/thumbnail');
const originalFetch = global.fetch;

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => body === null ? '' : JSON.stringify(body)
  };
}

async function run() {
  const currentSession = {
    baseUrl: 'https://api.example',
    ingestUrl: 'https://ingest.example',
    accessToken: 'access',
    refreshToken: 'refresh'
  };
  require.cache[sessionPath] = {
    id: sessionPath,
    filename: sessionPath,
    loaded: true,
    exports: {
      get: () => currentSession,
      updateTokens: (tokens) => Object.assign(currentSession, tokens)
    }
  };
  delete require.cache[apiPath];
  const api = require(apiPath);

  // La app ya no trae ningun servidor de fabrica: se elige en Herramientas.
  assert.throws(() => require('../dist/main/core/config'), /Cannot find module/);
  assert.strictEqual(api.validateServerUrl(' https://example.test/api/ '), 'https://example.test/api');
  for (const value of ['http://example.test', 'https://user:pass@example.test', 'https://example.test/?token=x', 'not a url']) {
    assert.throws(() => api.validateServerUrl(value), /URL|HTTPS/);
  }
  global.fetch = async () => response(503, { detail: 'disabled' });
  assert.strictEqual((await api.checkIngestEndpoint('https://api.example.test')).available, false);
  global.fetch = async () => response(401, { detail: 'unauthorized' });
  assert.strictEqual((await api.checkIngestEndpoint('https://api.example.test')).available, true);

  // «Probar y guardar» solo acepta un servidor que se presenta como FreeFrame.
  let probed = null;
  global.fetch = async (url, options) => {
    probed = { url: String(url), options };
    return response(200, { name: 'FreeFrame', web_url: 'https://web.example.test' });
  };
  assert.deepStrictEqual(await api.probeServer(' https://api.example.test/ '),
    { apiUrl: 'https://api.example.test', webUrl: 'https://web.example.test' });
  assert.strictEqual(probed.url, 'https://api.example.test/hls-ingest/desktop-server');
  assert.strictEqual(probed.options.redirect, 'manual', 'no sigue redirecciones a otro host');
  global.fetch = async () => response(200, { name: 'Otra cosa' });
  await assert.rejects(api.probeServer('https://api.example.test'), /no es un servidor de FreeFrame/);
  global.fetch = async () => response(404, { detail: 'Not Found' });
  await assert.rejects(api.probeServer('https://api.example.test'), /no es un servidor de FreeFrame/);
  global.fetch = async () => { throw new TypeError('fetch failed'); };
  await assert.rejects(api.probeServer('https://api.example.test'), /No se pudo conectar/);
  // El mensaje de red incluye el codigo real (cause.code) para poder diagnosticar.
  global.fetch = async () => {
    throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
  };
  const savedDelays = api.networkRetry.delaysMs;
  api.networkRetry.delaysMs = [0, 0];
  await assert.rejects(api.authed('/auth/me'), /No se pudo conectar con el servidor: fetch failed \(ECONNRESET\)/);

  // Una consulta GET se repite tras un corte de red; una escritura nunca.
  let attempts = 0;
  global.fetch = async () => {
    attempts += 1;
    if (attempts < 3) throw new TypeError('fetch failed');
    return response(200, { id: 'me' });
  };
  assert.deepStrictEqual(await api.authed('/auth/me'), { id: 'me' });
  assert.strictEqual(attempts, 3, 'dos reintentos antes de rendirse');
  attempts = 0;
  global.fetch = async () => { attempts += 1; throw new TypeError('fetch failed'); };
  await assert.rejects(api.authed('/auth/me'), (error) => error.offline === true);
  assert.strictEqual(attempts, 3, 'tras dos reintentos se informa el error');
  attempts = 0;
  await assert.rejects(api.authed('/projects/p', { method: 'PATCH', body: { name: 'x' } }), /No se pudo conectar/);
  assert.strictEqual(attempts, 1, 'una escritura no se repite');
  attempts = 0;
  global.fetch = async (url, options) => {
    attempts += 1;
    return new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    });
  };
  await assert.rejects(api.authed('/auth/me', { timeoutMs: 5 }), /tardo demasiado/);
  assert.strictEqual(attempts, 1, 'un timeout no se repite');
  assert.deepStrictEqual(savedDelays, [1000, 2000], 'esperas de 1 s y 2 s entre intentos');
  api.networkRetry.delaysMs = savedDelays;

  global.fetch = async () => response(200, { name: 'FreeFrame', web_url: 'javascript:alert(1)' });
  assert.strictEqual((await api.probeServer('https://api.example.test')).webUrl, null,
    'una dirección web rara no se guarda');
  await assert.rejects(api.probeServer('http://api.example.test'), /HTTPS/);

  global.fetch = async () => response(200, { access_token: 'a', refresh_token: 'r' });
  assert.deepStrictEqual(await api.login('https://api.example/', 'a@b.test', 'secret'), {
    accessToken: 'a', refreshToken: 'r', needsPassword: false
  });

  global.fetch = async () => response(200, { access_token: 'a' });
  await assert.rejects(
    api.login('https://api.example', 'a@b.test', 'secret'),
    /falta refresh_token/,
    'rechaza una respuesta de login incompleta'
  );

  global.fetch = async () => response(200, { asset_id: 'asset', version_id: 'version' });
  await assert.rejects(
    api.initiateIngest({ project_id: 'project' }),
    /falta s3_prefix/,
    'rechaza una reserva de ingesta incompleta'
  );

  let calls = 0;
  global.fetch = async (url) => {
    calls += 1;
    if (calls === 1) return response(401, { detail: 'expired' });
    if (String(url).endsWith('/auth/refresh')) {
      return response(200, { access_token: 'renewed', refresh_token: 'rotated' });
    }
    return response(200, [{ id: 'p1', name: 'Proyecto' }]);
  };
  assert.deepStrictEqual(await api.listProjects(), [
    { id: 'p1', name: 'Proyecto', role: null, assetCount: 0, storageBytes: 0 }
  ]);
  assert.strictEqual(currentSession.accessToken, 'renewed', 'renueva el token una sola vez');
  assert.strictEqual(calls, 3, 'reintenta la petición original después de renovar');

  global.fetch = async () => response(200, [{ id: 'p2', name: 'Con peso', asset_count: 3, storage_bytes: 2048 }]);
  assert.deepStrictEqual(await api.listProjects(), [
    { id: 'p2', name: 'Con peso', role: null, assetCount: 3, storageBytes: 2048 }
  ], 'conserva el tamaño del proyecto para mostrarlo junto a sus videos');

  global.fetch = async (url) => {
    assert(String(url).endsWith('/instance/settings'), 'lee el uso desde la configuración de la instancia');
    return response(200, { storage_used_bytes: 5000, storage_limit_bytes: 0 });
  };
  assert.deepStrictEqual(await api.storageUsage(), { usedBytes: 5000, limitBytes: 0 });
  global.fetch = async () => response(200, { storage_used_bytes: -1 });
  assert.deepStrictEqual(await api.storageUsage(), { usedBytes: 0, limitBytes: 0 }, 'sin datos útiles no inventa uso');

  global.fetch = async (url) => {
    assert(String(url).endsWith('/assets/asset-1/stream'));
    return response(200, { url: '/stream/hls/master.m3u8?token=short-lived' });
  };
  assert.deepStrictEqual(await api.getAssetStream('asset-1'), {
    url: 'https://api.example/stream/hls/master.m3u8?token=short-lived'
  }, 'resuelve la ruta relativa del proxy HLS contra FreeFrame');

  global.fetch = async () => response(200, {});
  await assert.rejects(api.getAssetStream('asset-1'), /falta stream\.url/,
    'rechaza una respuesta de reproducción incompatible');

  // --- Configuración del proyecto -------------------------------------------
  const projectBody = {
    id: 'p1', name: 'Clases', description: 'Cursos 2027', is_public: false,
    poster_url: 'https://r2.example/poster.jpg?sig=1', role: 'owner',
    asset_count: 4, storage_bytes: 100, member_count: 2
  };
  const projectDetails = {
    id: 'p1', name: 'Clases', description: 'Cursos 2027', isPublic: false,
    posterUrl: 'https://r2.example/poster.jpg?sig=1', role: 'owner',
    assetCount: 4, storageBytes: 100, memberCount: 2
  };
  global.fetch = async (url) => {
    assert(String(url).endsWith('/projects/p1'));
    return response(200, projectBody);
  };
  assert.deepStrictEqual(await api.getProject('p1'), projectDetails);

  let patched = null;
  global.fetch = async (url, options) => {
    patched = { url: String(url), method: options.method, body: JSON.parse(options.body) };
    return response(200, { ...projectBody, name: 'Clases 2027', description: null, is_public: true });
  };
  const updated = await api.updateProject('p1', { name: 'Clases 2027', description: '', isPublic: true });
  assert.deepStrictEqual(patched, {
    url: 'https://api.example/projects/p1', method: 'PATCH',
    body: { name: 'Clases 2027', description: null, is_public: true }
  }, 'una descripción vacía se borra en el servidor');
  assert.strictEqual(updated.name, 'Clases 2027');
  assert.strictEqual(updated.isPublic, true);

  global.fetch = async () => response(200, { ...projectBody, poster_url: 'javascript:alert(1)' });
  assert.strictEqual((await api.getProject('p1')).posterUrl, null, 'una portada con dirección rara no se muestra');

  const posterDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-poster-'));
  const posterPath = path.join(posterDir, 'portada.png');
  fs.writeFileSync(posterPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  let posted = null;
  global.fetch = async (url, options) => {
    posted = { url: String(url), method: options.method, form: options.body, type: options.headers['Content-Type'] };
    return response(200, projectBody);
  };
  await api.uploadProjectPoster('p1', posterPath);
  assert.strictEqual(posted.url, 'https://api.example/projects/p1/poster');
  assert.strictEqual(posted.method, 'POST');
  assert.strictEqual(posted.type, undefined, 'el navegador de Node pone el límite del multipart');
  const sentFile = posted.form.get('file');
  assert.strictEqual(sentFile.type, 'image/png');
  assert.strictEqual(sentFile.size, 4);

  fs.writeFileSync(path.join(posterDir, 'portada.bmp'), Buffer.from([1]));
  await assert.rejects(api.uploadProjectPoster('p1', path.join(posterDir, 'portada.bmp')), /JPG, PNG, WebP o GIF/);
  fs.rmSync(posterDir, { recursive: true, force: true });

  global.fetch = async (url, options) => {
    assert.strictEqual(String(url), 'https://api.example/projects/p1/poster');
    assert.strictEqual(options.method, 'DELETE');
    return { ok: true, status: 204, text: async () => '', json: async () => null };
  };
  assert.deepStrictEqual(await api.removeProjectPoster('p1'), { removed: true });

  global.fetch = async (url, options) => {
    assert.strictEqual(String(url), 'https://ingest.example/hls-ingest/search?q=Clase%20web');
    assert.strictEqual(options.headers.Authorization, 'Bearer renewed');
    return response(200, { results: [{
      kind: 'video', id: 'asset-search', name: 'Clase web', status: 'ready',
      project_id: 'project-1', project_name: 'Clases',
      folder_id: 'folder-1', folder_name: 'Módulo 1', folder_path: [], updated_at: '2026-09-10T12:00:00Z'
    }] });
  };
  assert.deepStrictEqual(await api.search('Clase web'), [{
    kind: 'video', id: 'asset-search', name: 'Clase web', status: 'ready',
    project_id: 'project-1', project_name: 'Clases',
    folder_id: 'folder-1', folder_name: 'Módulo 1', folder_path: [], updated_at: '2026-09-10T12:00:00Z'
  }], 'la búsqueda usa el sidecar autenticado y normaliza videos, carpetas y proyectos');

  global.fetch = async () => response(200, {});
  await assert.rejects(api.search('Clase'), /falta results/,
    'rechaza una respuesta de búsqueda incompatible');

  global.fetch = async (url) => {
    assert(String(url).endsWith('/hls-ingest/assets/asset-1/thumbnail/presign'));
    return response(200, {
      asset_id: 'asset-1', version_id: 'version-1', thumbnail_id: 'thumb-1', upload_url: 'https://r2.example/thumbnail.jpg',
      content_type: 'image/jpeg', cache_control: 'max-age=86400', max_bytes: 10485760
    });
  };
  assert.deepStrictEqual(await api.presignThumbnail('asset-1'), {
    assetId: 'asset-1', versionId: 'version-1', thumbnailId: 'thumb-1', url: 'https://r2.example/thumbnail.jpg',
    contentType: 'image/jpeg', cacheControl: 'max-age=86400', maxBytes: 10485760
  }, 'valida y normaliza la firma de miniatura');

  global.fetch = async (url) => {
    assert(String(url).endsWith('/hls-ingest/assets/asset-1/thumbnail/history'));
    return response(200, { thumbnails: [{
      id: 'thumb-1', version_id: 'version-1', url: 'https://r2.example/thumb-1.jpg',
      size_bytes: 1234, source: 'upload', is_active: true, created_at: '2026-09-09T10:00:00Z'
    }] });
  };
  assert.deepStrictEqual(await api.thumbnailHistory('asset-1'), [{
    id: 'thumb-1', versionId: 'version-1', url: 'https://r2.example/thumb-1.jpg',
    sizeBytes: 1234, source: 'upload', isActive: true, createdAt: '2026-09-09T10:00:00Z'
  }], 'normaliza el historial activable de miniaturas');

  global.fetch = async (url) => {
    assert(String(url).endsWith('/hls-ingest/assets/asset-1/thumbnail/activate'));
    return response(200, { asset_id: 'asset-1', version_id: 'version-1', thumbnail_id: 'thumb-1',
      thumbnail_key: 'processed/project/asset/version/thumbnails/thumb-1.jpg', size_bytes: 1234 });
  };
  assert.strictEqual((await api.activateThumbnail('asset-1', 'thumb-1')).thumbnailId, 'thumb-1',
    'activa una miniatura anterior mediante la ruta segura');

  global.fetch = async (url, options) => {
    assert.strictEqual(String(url), 'https://ingest.example/hls-ingest/assets/asset-1/purge',
      'el borrado definitivo va al sidecar, no a la API de FreeFrame');
    assert.strictEqual(options.method, 'POST');
    return response(200, {
      asset_id: 'asset-1',
      deleted_objects: 42,
      failed_objects: 2,
      prefixes: ['processed/project/asset-1/version-1/']
    });
  };
  assert.deepStrictEqual(await api.purgeAsset('asset-1'), {
    assetId: 'asset-1',
    deletedObjects: 42,
    failedObjects: 2,
    prefixes: ['processed/project/asset-1/version-1/']
  }, 'normaliza el resultado del borrado definitivo');

  global.fetch = async () => response(200, { deleted_objects: 1 });
  await assert.rejects(api.purgeAsset('asset-1'), /falta asset_id/,
    'una respuesta sin asset_id no se toma como borrado válido');

  global.fetch = async (url) => {
    assert.strictEqual(String(url), 'https://ingest.example/hls-ingest/projects/trash');
    return response(200, {
      projects: [{ id: 'project-deleted', name: 'Eliminado', deleted_at: '2026-09-22T00:00:00Z' }],
      purged_asset_ids: ['asset-purged'],
      purged_folder_ids: ['folder-purged'],
      retention_days: 30
    });
  };
  assert.deepStrictEqual(await api.listDeletedProjects(), {
    projects: [{
      id: 'project-deleted', name: 'Eliminado', role: 'owner', deleted_at: '2026-09-22T00:00:00Z'
    }],
    purgedAssetIds: ['asset-purged'],
    purgedFolderIds: ['folder-purged'],
    retentionDays: 30
  }, 'normaliza la papelera global y sus exclusiones persistentes');

  global.fetch = async (url, options) => {
    assert.strictEqual(String(url), 'https://ingest.example/hls-ingest/projects/project-deleted/restore');
    assert.strictEqual(options.method, 'POST');
    return response(200, { id: 'project-deleted', name: 'Restaurado', role: 'owner' });
  };
  assert.deepStrictEqual(await api.restoreProject('project-deleted'), {
    id: 'project-deleted', name: 'Restaurado', role: 'owner'
  }, 'restaura proyectos mediante el sidecar');

  global.fetch = async (url, options) => {
    assert.strictEqual(String(url), 'https://ingest.example/hls-ingest/projects/project-deleted/purge');
    assert.strictEqual(options.method, 'POST');
    return response(200, { project_id: 'project-deleted', deleted_objects: 12, prefixes: ['processed/project-deleted/'] });
  };
  assert.deepStrictEqual(await api.purgeProject('project-deleted'), {
    projectId: 'project-deleted', deletedObjects: 12, failedObjects: 0, prefixes: ['processed/project-deleted/']
  }, 'normaliza la purga definitiva del proyecto');

  delete require.cache[thumbnailPath];
  const thumbnail = require(thumbnailPath);
  assert.strictEqual(
    thumbnail.validatedStreamUrl('https://api.example/stream/hls/master.m3u8?token=short-lived'),
    'https://api.example/stream/hls/master.m3u8?token=short-lived',
    'acepta únicamente el proxy HLS de la sesión activa'
  );
  assert.throws(
    () => thumbnail.validatedStreamUrl('https://evil.example/stream/hls/master.m3u8?token=stolen'),
    /proxy seguro/,
    'no permite que FFmpeg consulte una dirección externa inyectada desde el renderer'
  );

  const { ensurePublicAssetShare } = require(autoSharePath);
  const automaticOptions = {
    visibility: 'public', permission: 'view', allow_download: false,
    show_versions: false, show_watermark: false, password: null, expires_at: null
  };
  const existingShare = { token: 'existing', is_active: true, ...automaticOptions };
  let createCalls = 0;
  let updateCalls = 0;
  let deleteCalls = 0;
  assert.strictEqual(await ensurePublicAssetShare({
    listAssetShares: async () => [existingShare],
    createShare: async () => { createCalls += 1; return { token: 'new' }; },
    updateShare: async () => { updateCalls += 1; return existingShare; },
    deleteShare: async () => { deleteCalls += 1; }
  }, 'asset-1', 'Video'), existingShare, 'reutiliza el enlace activo del asset');
  assert.strictEqual(createCalls, 0, 'no duplica enlaces existentes');
  assert.strictEqual(updateCalls, 0, 'no reescribe un enlace automático ya correcto');

  const preserved = await ensurePublicAssetShare({
    listAssetShares: async () => [{ token: 'legacy', is_active: true, visibility: 'public',
      permission: 'comment', allow_download: true, show_versions: true, show_watermark: true }],
    createShare: async () => { throw new Error('no debe crear otro enlace'); },
    updateShare: async () => { throw new Error('no debe alterar opciones elegidas por el usuario'); },
    deleteShare: async () => { deleteCalls += 1; }
  }, 'asset-1', 'Video');
  assert.strictEqual(preserved.token, 'legacy');
  assert.strictEqual(preserved.permission, 'comment',
    'una nueva versión conserva las opciones elegidas por el usuario');

  const normalizedPrivate = await ensurePublicAssetShare({
    listAssetShares: async () => [{ token: 'private', is_active: true, visibility: 'private' }],
    createShare: async () => { throw new Error('no debe duplicar el enlace'); },
    updateShare: async () => { throw new Error('no debe alterar el enlace'); },
    deleteShare: async () => { deleteCalls += 1; }
  }, 'asset-1', 'Video');
  assert.strictEqual(normalizedPrivate.token, 'private', 'reutiliza el único enlace activo sin duplicarlo');

  const duplicatePrimary = { token: 'a-primary', is_active: true, ...automaticOptions };
  const reused = await ensurePublicAssetShare({
    listAssetShares: async () => [
      { token: 'z-extra', is_active: true, visibility: 'secure' },
      duplicatePrimary
    ],
    createShare: async () => { throw new Error('no esperado'); },
    updateShare: async () => { throw new Error('no esperado'); },
    deleteShare: async () => { throw new Error('no debe borrar enlaces del usuario'); }
  }, 'asset-duplicates', 'Video');
  assert.strictEqual(reused.token, 'a-primary', 'reutiliza un enlace existente');
  assert.strictEqual(deleteCalls, 0, 'nunca elimina, regenera ni modifica enlaces existentes');

  let concurrentLists = 0;
  let concurrentCreates = 0;
  const concurrentClient = {
    listAssetShares: async () => {
      concurrentLists += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return [];
    },
    createShare: async (_type, _id, options) => {
      concurrentCreates += 1;
      return { token: 'single-concurrent', is_active: true, ...options };
    },
    updateShare: async () => { throw new Error('no esperado'); },
    deleteShare: async () => { throw new Error('no esperado'); }
  };
  const concurrentShares = await Promise.all([
    ensurePublicAssetShare(concurrentClient, 'asset-concurrent', 'Video'),
    ensurePublicAssetShare(concurrentClient, 'asset-concurrent', 'Video')
  ]);
  assert.strictEqual(concurrentLists, 1, 'serializa comprobaciones simultáneas del mismo asset');
  assert.strictEqual(concurrentCreates, 1, 'una doble solicitud concurrente crea un solo enlace');
  assert.strictEqual(concurrentShares[0].token, concurrentShares[1].token,
    'las solicitudes concurrentes comparten el mismo resultado');

  let createdOptions = null;
  const createdShare = await ensurePublicAssetShare({
    listAssetShares: async () => [],
    createShare: async (_type, _id, options) => {
      createdOptions = options;
      return { token: 'created', is_active: true, ...options };
    },
    updateShare: async () => { throw new Error('no esperado'); },
    deleteShare: async () => { deleteCalls += 1; }
  }, 'asset-1', 'Video');
  assert.strictEqual(createdShare.token, 'created');
  assert.deepStrictEqual(createdOptions, {
    title: 'Video', ...automaticOptions
  }, 'crea un enlace público de solo lectura sin opciones adicionales');
  await assert.rejects(ensurePublicAssetShare({
    listAssetShares: async () => [],
    createShare: async () => ({}),
    updateShare: async () => ({}),
    deleteShare: async () => { deleteCalls += 1; }
  }, 'asset-1', 'Video'), /enlace público incompleto/,
  'rechaza enlaces creados sin token');
  const notRecreated = await ensurePublicAssetShare({
    listAssetShares: async () => [{ token: 'revoked', is_active: false }],
    createShare: async () => { throw new Error('una versión nueva no debe regenerar el enlace'); },
    updateShare: async () => { throw new Error('no esperado'); },
    deleteShare: async () => { throw new Error('no esperado'); }
  }, 'asset-old', 'Video', { create: false });
  assert.strictEqual(notRecreated, null,
    'una versión nueva de un video sin enlace activo no crea ni regenera enlaces');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freeframe-upload-'));
  try {
    fs.mkdirSync(path.join(tempDir, '720p'));
    fs.writeFileSync(path.join(tempDir, 'master.m3u8'), '#EXTM3U');
    fs.writeFileSync(path.join(tempDir, '720p', 'playlist.m3u8'), '#EXTM3U');
    fs.writeFileSync(path.join(tempDir, '720p', 'seg_000.ts'), 'segment');

    const putOrder = [];
    const fakeApi = {
      initiateIngest: async () => ({ assetId: 'asset', versionId: 'version', s3Prefix: 'prefix' }),
      initiateVersion: async () => { throw new Error('no esperado'); },
      presignBatch: async (_versionId, files) => ({
        targets: files.map((file) => ({
          path: file.path,
          url: `https://r2.example/${file.path}`,
          contentType: file.path.endsWith('.ts') ? 'video/mp2t' : 'application/vnd.apple.mpegurl',
          cacheControl: null
        }))
      }),
      completeIngest: async () => ({ assetId: 'asset', versionId: 'version', status: 'ready' }),
      abortIngest: async () => true,
      listUploadedFiles: async () => { throw new Error('no esperado'); }
    };
    require.cache[apiPath] = { id: apiPath, filename: apiPath, loaded: true, exports: fakeApi };
    delete require.cache[uploaderPath];
    const uploader = require(uploaderPath);
    global.fetch = async (url) => {
      putOrder.push(String(url));
      return response(200, null);
    };

    const result = await uploader.uploadHlsFolder({
      outputDir: tempDir,
      metadata: { title: 'Prueba', renditions: [{ name: '720p', width: 1280, height: 720 }] },
      projectId: 'project'
    });
    assert.strictEqual(result.status, 'ready');
    assert(putOrder.at(-1).endsWith('/master.m3u8'), 'master.m3u8 es el último PUT real');

    // Pausar ya no espera dentro de la subida: corta el intento y devuelve el
    // control a la cola. Antes se quedaba aqui girando y congelaba toda la cola.
    putOrder.length = 0;
    let aborted = 0;
    fakeApi.abortIngest = async () => { aborted += 1; return true; };
    const reserved = [];
    await assert.rejects(uploader.uploadHlsFolder({
      outputDir: tempDir,
      metadata: { title: 'Pausada', renditions: [{ name: '720p', width: 1280, height: 720 }] },
      projectId: 'project',
      control: { cancelled: false, paused: true },
      onReserved: (assetId) => reserved.push(assetId)
    }), /paused/, 'pausar corta el intento en vez de bloquear la cola');
    assert.strictEqual(putOrder.length, 0, 'una subida pausada no inicia PUT nuevos');
    assert.deepStrictEqual(reserved, ['asset'], 'el asset reservado se avisa antes de subir un byte');
    assert.strictEqual(aborted, 0, 'pausar no aborta la version: reanudar tiene que poder reusar el asset');

    // Al reanudar se reusa el asset ya reservado, asi que el video no se
    // duplica aunque el intento anterior quedara a medias.
    putOrder.length = 0;
    const versionCalls = [];
    fakeApi.initiateVersion = async (assetId) => {
      versionCalls.push(assetId);
      return { assetId, versionId: 'version-2', s3Prefix: 'prefix' };
    };
    const resumed = await uploader.uploadHlsFolder({
      outputDir: tempDir,
      metadata: { title: 'Pausada', renditions: [{ name: '720p', width: 1280, height: 720 }] },
      projectId: 'project',
      assetId: 'asset'
    });
    assert.strictEqual(resumed.status, 'ready', 'reanudar completa la subida');
    assert.deepStrictEqual(versionCalls, ['asset'], 'el reintento crea una version del mismo asset, no un asset nuevo');

    // Reanudar sobre la version abierta del intento anterior: lo que el bucket
    // ya tiene con el tamano correcto no se vuelve a mandar. Es el caso del
    // 500 transitorio de R2 en un segmento suelto de miles.
    putOrder.length = 0;
    versionCalls.length = 0;
    let initiateCalls = 0;
    const countingInitiate = fakeApi.initiateIngest;
    fakeApi.initiateIngest = async (...args) => { initiateCalls += 1; return countingInitiate(...args); };
    fakeApi.listUploadedFiles = async (versionId) => ({
      versionId,
      assetId: 'asset',
      s3Prefix: 'prefix',
      files: [
        { path: '720p/seg_000.ts', sizeBytes: fs.statSync(path.join(tempDir, '720p', 'seg_000.ts')).size },
        { path: '720p/playlist.m3u8', sizeBytes: 1 },
        { path: 'master.m3u8', sizeBytes: fs.statSync(path.join(tempDir, 'master.m3u8')).size }
      ]
    });
    const continued = await uploader.uploadHlsFolder({
      outputDir: tempDir,
      metadata: { title: 'Reanudada', renditions: [{ name: '720p', width: 1280, height: 720 }] },
      projectId: 'project',
      assetId: 'asset',
      resumeVersionId: 'version-abierta'
    });
    assert.strictEqual(continued.versionId, 'version', 'reanudar completa la subida');
    assert.strictEqual(initiateCalls, 0, 'reanudar no crea un asset nuevo');
    assert.deepStrictEqual(versionCalls, [], 'reanudar no abre otra version: el prefijo remoto debe seguir siendo el mismo');
    assert.deepStrictEqual(putOrder.map((url) => url.split('/').slice(3).join('/')),
      ['720p/playlist.m3u8', 'master.m3u8'],
      'solo se reenvia lo que falta y lo que llego con otro tamano; el master siempre va al final');

    // Un servidor que no conoce la ruta (version ya cerrada, o instalacion
    // vieja) no debe impedir el reintento: se empieza de cero y se sube todo.
    putOrder.length = 0;
    versionCalls.length = 0;
    fakeApi.listUploadedFiles = async () => { throw new Error('Upload is no longer open'); };
    const restarted = await uploader.uploadHlsFolder({
      outputDir: tempDir,
      metadata: { title: 'Reiniciada', renditions: [{ name: '720p', width: 1280, height: 720 }] },
      projectId: 'project',
      assetId: 'asset',
      resumeVersionId: 'version-cerrada'
    });
    assert.strictEqual(restarted.status, 'ready', 'una version irreanudable no rompe el reintento');
    assert.deepStrictEqual(versionCalls, ['asset'], 'si no se puede reanudar se abre una version nueva');
    assert.strictEqual(putOrder.length, 3, 'sin reanudacion posible se reenvia la carpeta completa');

    // La version abierta se anuncia antes de subir un byte, y un fallo de
    // subida NO la aborta: cerrarla dejaria inalcanzables los segmentos que si
    // llegaron, porque la version forma parte de la ruta remota.
    //
    // Se usa un 403, que no se reintenta, para no esperar los seis intentos con
    // retroceso exponencial: la rama que decide abortar es la misma.
    putOrder.length = 0;
    aborted = 0;
    const openedVersions = [];
    fakeApi.listUploadedFiles = async () => { throw new Error('no esperado'); };
    global.fetch = async (url) => {
      putOrder.push(String(url));
      return String(url).endsWith('/720p/seg_000.ts')
        ? response(403, null)
        : response(200, null);
    };
    await assert.rejects(uploader.uploadHlsFolder({
      outputDir: tempDir,
      metadata: { title: 'Fallida', renditions: [{ name: '720p', width: 1280, height: 720 }] },
      projectId: 'project',
      assetId: 'asset',
      onVersionOpen: (versionId) => openedVersions.push(versionId)
    }), /respondio 403/, 'un PUT rechazado hace fallar la subida');
    assert.strictEqual(putOrder.filter((url) => url.endsWith('/720p/seg_000.ts')).length, 1,
      'un 403 no se reintenta: insistir no cambia la firma');
    assert(!putOrder.some((url) => url.endsWith('/master.m3u8')),
      'el master no se sube si falto un segmento');
    assert.deepStrictEqual(openedVersions, ['version-2'], 'la version abierta se avisa para que el reintento la retome');
    assert.strictEqual(aborted, 0, 'un fallo de subida deja la version viva para poder reanudarla');

    global.fetch = async (url) => {
      putOrder.push(String(url));
      return response(200, null);
    };

    let inFlightSignal = null;
    global.fetch = async (_url, options) => new Promise((_resolve, reject) => {
      inFlightSignal = options.signal;
      options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        { once: true });
    });
    const controller = new AbortController();
    const cancelledControl = {
      cancelled: false,
      signal: controller.signal,
      abort: () => controller.abort()
    };
    const cancelledUpload = uploader.uploadHlsFolder({
      outputDir: tempDir,
      metadata: { title: 'Cancelada', renditions: [{ name: '720p', width: 1280, height: 720 }] },
      projectId: 'project',
      control: cancelledControl
    });
    while (!inFlightSignal) await new Promise((resolve) => setTimeout(resolve, 5));
    cancelledControl.cancelled = true;
    cancelledControl.abort();
    await assert.rejects(cancelledUpload, /cancelled/,
      'cancelar aborta el PUT en curso sin esperar a que termine');
    assert.strictEqual(inFlightSignal.aborted, true, 'la transferencia activa recibe AbortSignal');

    // --- Un corte de red no hace fallar la subida: espera y sigue ---
    const connection = [];
    let dropped = 0;
    let completes = 0;
    fakeApi.completeIngest = async () => {
      completes += 1;
      // La primera respuesta de /complete se pierde por el corte.
      if (completes === 1) throw new TypeError('fetch failed');
      return { assetId: 'asset', versionId: 'version', status: 'ready' };
    };
    global.fetch = async (url) => {
      if (String(url).endsWith('/720p/seg_000.ts') && dropped < 3) {
        dropped += 1;
        throw new TypeError('fetch failed');
      }
      return response(200, null);
    };
    const survived = await uploader.uploadHlsFolder({
      outputDir: tempDir,
      metadata: { title: 'Sin red', renditions: [{ name: '720p', width: 1280, height: 720 }] },
      projectId: 'project',
      reconnectDelays: [5],
      onConnection: (state) => connection.push(state)
    });
    assert.strictEqual(survived.status, 'ready', 'tras recuperar la red la subida termina sin error');
    assert.strictEqual(dropped, 3, 'el segmento se reintentó hasta que volvió la conexión');
    assert.strictEqual(completes, 2, 'cerrar la versión también se reintenta tras un corte');
    assert.deepStrictEqual(connection, ['offline', 'online', 'offline', 'online'],
      'cada corte se avisa una sola vez, junto con su recuperación');

    // Cancelar durante la espera de reconexión corta en el acto y descarta.
    let discarded = null;
    global.fetch = async () => { throw new TypeError('fetch failed'); };
    const waitingControl = { cancelled: false };
    const waiting = uploader.uploadHlsFolder({
      outputDir: tempDir,
      metadata: { title: 'Cancelada sin red', renditions: [{ name: '720p', width: 1280, height: 720 }] },
      projectId: 'project',
      control: waitingControl,
      reconnectDelays: [60_000],
      discard: async (versionId) => { discarded = versionId; }
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    waitingControl.cancelled = true;
    await assert.rejects(waiting, /cancelled/, 'cancelar no espera a que vuelva la red');
    assert.strictEqual(discarded, 'version', 'lo cancelado se descarta con el descarte persistente');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  console.log('freeframe-client: PASS');
}

run().finally(() => {
  global.fetch = originalFetch;
  delete require.cache[apiPath];
  delete require.cache[sessionPath];
  delete require.cache[uploaderPath];
  delete require.cache[autoSharePath];
  delete require.cache[thumbnailPath];
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
