'use strict';

/**
 * Servidor HTTP del sidecar de ingesta.
 *
 * Usa el modulo `http` nativo en vez de un framework. Son cinco rutas con un
 * cuerpo JSON: un framework agregaria decenas de dependencias transitivas a un
 * servicio que toca la base de produccion, y cada una es superficie de ataque.
 *
 * El servicio esta pensado para vivir dentro de la red interna de Docker junto
 * a FreeFrame, alcanzable desde afuera solo por el proxy de Dokploy.
 */

const http = require('http');

const configModule = require('./config');
const db = require('./db');
const s3 = require('./s3');

const initiate = require('./routes/initiate');
const presignBatch = require('./routes/presignBatch');
const complete = require('./routes/complete');
const abort = require('./routes/abort');
const initiateVersion = require('./routes/initiateVersion');
const criticalAlert = require('./routes/criticalAlert');
const desktopVersion = require('./routes/desktopVersion');
const thumbnail = require('./routes/thumbnail');
const search = require('./routes/search');
const purge = require('./routes/purge');
const folderPurge = require('./routes/folderPurge');
const orphans = require('./routes/orphans');
const projectTrash = require('./routes/projectTrash');
const uploadedFiles = require('./routes/uploadedFiles');

// Un lote de 500 archivos con rutas largas ronda los 60 KB. El tope corta
// cuerpos absurdos antes de gastar memoria parseandolos.
const MAX_BODY_BYTES = 2 * 1024 * 1024;

const ROUTES = {
  'GET /hls-ingest/search': search.handle,
  'POST /hls-ingest/initiate': initiate.handle,
  'POST /hls-ingest/presign-batch': presignBatch.handle,
  'POST /hls-ingest/complete': complete.handle,
  'POST /hls-ingest/abort': abort.handle
};

function matchRoute(method, pathname, extra = null) {
  const exact = ROUTES[`${method} ${pathname}`];
  if (exact) return { handler: exact, params: {} };
  if (extra && extra[`${method} ${pathname}`]) {
    return { handler: extra[`${method} ${pathname}`], params: {} };
  }
  const thumbnailMatch = pathname.match(/^\/hls-ingest\/assets\/([0-9a-f-]{36})\/thumbnail\/(presign|complete|history|activate)$/i);
  if (thumbnailMatch) {
    const action = thumbnailMatch[2].toLowerCase();
    const allowed = action === 'history' ? method === 'GET' : method === 'POST';
    if (!allowed) return null;
    return {
      handler: action === 'presign' ? thumbnail.presign
        : action === 'complete' ? thumbnail.complete
          : action === 'history' ? thumbnail.history : thumbnail.activate,
      params: { assetId: thumbnailMatch[1] }
    };
  }
  const purgeMatch = method === 'POST'
    ? pathname.match(/^\/hls-ingest\/assets\/([0-9a-f-]{36})\/purge$/i)
    : null;
  if (purgeMatch) {
    return { handler: purge.handle, params: { assetId: purgeMatch[1] } };
  }
  const folderPurgeMatch = method === 'POST'
    ? pathname.match(/^\/hls-ingest\/folders\/([0-9a-f-]{36})\/purge$/i)
    : null;
  if (folderPurgeMatch) {
    return { handler: folderPurge.handle, params: { folderId: folderPurgeMatch[1] } };
  }
  if (method === 'GET' && pathname === '/hls-ingest/projects/trash') {
    return { handler: projectTrash.list, params: {} };
  }
  const orphanMatch = pathname.match(/^\/hls-ingest\/projects\/([0-9a-f-]{36})\/orphans$/i);
  if (orphanMatch) {
    if (method === 'GET') return { handler: orphans.scan, params: { projectId: orphanMatch[1] } };
    if (method === 'POST') return { handler: orphans.purge, params: { projectId: orphanMatch[1] } };
    return null;
  }
  const projectTrashMatch = method === 'POST'
    ? pathname.match(/^\/hls-ingest\/projects\/([0-9a-f-]{36})\/(restore|purge)$/i)
    : null;
  if (projectTrashMatch) {
    return {
      handler: projectTrashMatch[2].toLowerCase() === 'restore' ? projectTrash.restore : projectTrash.purge,
      params: { projectId: projectTrashMatch[1] }
    };
  }
  const uploadedMatch = method === 'GET'
    ? pathname.match(/^\/hls-ingest\/versions\/([0-9a-f-]{36})\/uploaded$/i)
    : null;
  if (uploadedMatch) {
    return { handler: uploadedFiles.handle, params: { versionId: uploadedMatch[1] } };
  }
  const match = method === 'POST'
    ? pathname.match(/^\/hls-ingest\/assets\/([0-9a-f-]{36})\/versions$/i)
    : null;
  return match
    ? { handler: initiateVersion.handle, params: { assetId: match[1] } }
    : null;
}

/** Lee el cuerpo con tope de tamano y lo parsea como JSON. */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        const error = new Error('Request body too large');
        error.status = 413;
        req.destroy();
        reject(error);
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (!chunks.length) {
        resolve(null);
        return;
      }
      const text = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(JSON.parse(text));
      } catch {
        const error = new Error('Invalid JSON body');
        error.status = 400;
        reject(error);
      }
    });

    req.on('error', reject);
  });
}

/** Respuestas con el mismo formato que FastAPI, para que el cliente no cambie. */
function makeResponder(res) {
  return {
    json(status, payload) {
      const text = JSON.stringify(payload);
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(text)
      });
      res.end(text);
    },
    empty(status) {
      res.writeHead(status);
      res.end();
    },
    error(status, detail) {
      this.json(status, { detail });
    }
  };
}

function createServer(config, deps = {}) {
  const ctx = { config };

  // Las rutas opcionales solo existen si su configuracion esta presente. Sin
  // ella, un 404 hace que la feature sea indistinguible de una version que no
  // la tiene, en vez de confirmar que esta ahi pero mal configurada.
  const extraRoutes = {};
  if (config.alerts) {
    extraRoutes['POST /alerts/critical'] = criticalAlert.createHandler(config.alerts, deps.alerts || {}).handle;
  }
  if (config.desktopVersion) {
    extraRoutes['GET /hls-ingest/desktop-version'] = desktopVersion.handle;
  }

  return http.createServer(async (req, res) => {
    const responder = makeResponder(res);
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    req.query = Object.fromEntries(url.searchParams.entries());

    // El healthcheck no toca la base a proposito: sirve para saber si el
    // proceso responde, no si Postgres esta al dia. Mezclarlos haria que un
    // pico de carga en la base reinicie un contenedor que funciona bien.
    if (
      (req.method === 'GET' || req.method === 'HEAD') &&
      (pathname === '/health' || pathname === '/')
    ) {
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end();
      } else {
        responder.json(200, { status: 'ok', service: 'freeframe-ingest' });
      }
      return;
    }

    const route = matchRoute(req.method, pathname, extraRoutes);
    if (!route) {
      responder.error(404, 'Not Found');
      return;
    }

    try {
      req.body = await readBody(req);
      req.params = route.params;
      await route.handler(req, responder, ctx);
    } catch (error) {
      const status = error.status || 500;
      if (error.retryAfterSeconds) {
        res.setHeader('Retry-After', String(error.retryAfterSeconds));
      }
      if (status >= 500) {
        // El detalle interno se registra pero no se devuelve: un stack trace en
        // la respuesta filtra estructura de la base y rutas del servidor.
        // Un 502 del relay ya se registro en su handler, sin la URL del webhook.
        if (status !== 502) console.error(`[ingest] ${req.method} ${pathname} fallo:`, error);
        responder.error(status === 502 ? 502 : 500, status === 502 ? 'Alert delivery failed' : 'Internal server error');
      } else {
        responder.error(status, error.message);
      }
    }
  });
}

async function start() {
  let config;
  try {
    config = configModule.load();
  } catch (error) {
    console.error(`[ingest] configuracion invalida: ${error.message}`);
    process.exit(1);
  }

  db.init(config.databaseUrl);
  s3.init(config.s3);

  if (!config.skipSchemaCheck) {
    try {
      const problems = await db.verifySchema();
      if (problems.length) {
        console.error('[ingest] el esquema de la base no coincide con lo esperado:');
        for (const problem of problems) console.error(`  - ${problem}`);
        console.error('[ingest] abortando: revisa si FreeFrame cambio de version.');
        process.exit(1);
      }
    } catch (error) {
      console.error(`[ingest] no se pudo verificar el esquema: ${error.message}`);
      process.exit(1);
    }
  }

  try {
    await db.initOwnedSchema();
    const repaired = await db.repairFailedInitialAssets();
    if (repaired) console.log(`[ingest] assets iniciales fallidos reparados: ${repaired}`);
  } catch (error) {
    console.error(`[ingest] no se pudo preparar el historial de miniaturas: ${error.message}`);
    process.exit(1);
  }

  const server = createServer(config);
  server.listen(config.port, () => {
    console.log(`[ingest] escuchando en el puerto ${config.port}`);
    console.log(`[ingest] bucket=${config.s3.bucket} endpoint=${config.s3.endpoint}`);
    // Se informa el estado, nunca el token ni la URL del webhook.
    if (!config.alerts) {
      console.log('[ingest] relay de alertas criticas: desactivado');
    } else {
      console.log(
        `[ingest] relay de alertas criticas: activo (webhook ${config.alerts.webhookUrl ? 'configurado' : 'SIN configurar'})`
      );
    }
  });

  // Sin esto Docker espera diez segundos y mata el proceso a la fuerza, lo que
  // deja conexiones de Postgres colgadas hasta que expira el timeout del server.
  const shutdown = async (signal) => {
    console.log(`[ingest] ${signal} recibido, cerrando`);
    server.close();
    await db.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  return server;
}

module.exports = { createServer, start, readBody, matchRoute, MAX_BODY_BYTES };

if (require.main === module) {
  start();
}
