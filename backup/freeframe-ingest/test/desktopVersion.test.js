'use strict';

/**
 * Ruta publica con la version de escritorio.
 *
 * No necesita Postgres ni credenciales: la ruta no toca la base ni autentica a
 * proposito, porque la app pregunta antes de que nadie inicie sesion.
 */

const assert = require('assert');

const { createServer } = require('../src/server');

let pass = 0;
let fail = 0;

async function checkAsync(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`  PASS  ${name}`);
  } catch (error) {
    fail += 1;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${error.message}`);
  }
}

function baseConfig(desktopVersion) {
  return {
    port: 0,
    databaseUrl: 'postgresql://unused',
    jwtSecret: 'x',
    jwtAlgorithm: 'HS256',
    s3: { bucket: 'b', endpoint: 'https://e', region: 'auto', accessKeyId: 'k', secretAccessKey: 's' },
    maxUploadBytes: 0,
    userCacheSeconds: 60,
    skipSchemaCheck: true,
    alerts: null,
    desktopVersion
  };
}

/** Servidor real sobre un puerto efimero. */
async function withServer(cfg, run) {
  const server = createServer(cfg, {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const get = async (pathname) => {
    const response = await fetch(`${baseUrl}${pathname}`);
    const text = await response.text();
    let json = null;
    if (text) { try { json = JSON.parse(text); } catch { json = { raw: text }; } }
    return { status: response.status, body: json };
  };

  try {
    await run(get);
  } finally {
    server.close();
    await new Promise((resolve) => server.once('close', resolve));
  }
}

async function main() {
  console.log('\nversion de escritorio (ruta)');

  await checkAsync('publica version, enlace y notas', async () => {
    const cfg = baseConfig({
      version: '1.0.6',
      downloadUrl: 'https://drive.google.com/drive/folders/abc',
      notes: 'Avisa de versiones nuevas.'
    });
    await withServer(cfg, async (get) => {
      const response = await get('/hls-ingest/desktop-version');
      assert.strictEqual(response.status, 200);
      assert.deepStrictEqual(response.body, {
        version: '1.0.6',
        url: 'https://drive.google.com/drive/folders/abc',
        notes: 'Avisa de versiones nuevas.'
      });
    });
  });

  await checkAsync('sin configurar devuelve 404', async () => {
    await withServer(baseConfig(null), async (get) => {
      const response = await get('/hls-ingest/desktop-version');
      assert.strictEqual(response.status, 404);
    });
  });

  await checkAsync('no pide autenticacion ni toca la base', async () => {
    const cfg = baseConfig({ version: '2.3.4', downloadUrl: 'https://docs.google.com/x', notes: null });
    await withServer(cfg, async (get) => {
      const response = await get('/hls-ingest/desktop-version');
      assert.strictEqual(response.status, 200);
      assert.strictEqual(response.body.notes, null);
    });
  });

  await checkAsync('tolera la barra final', async () => {
    const cfg = baseConfig({ version: '1.0.6', downloadUrl: 'https://drive.google.com/x', notes: null });
    await withServer(cfg, async (get) => {
      const response = await get('/hls-ingest/desktop-version/');
      assert.strictEqual(response.status, 200);
    });
  });

  await checkAsync('solo responde a GET', async () => {
    const cfg = baseConfig({ version: '1.0.6', downloadUrl: 'https://drive.google.com/x', notes: null });
    const server = createServer(cfg, {});
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/hls-ingest/desktop-version`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      assert.strictEqual(response.status, 404);
      await response.text();
    } finally {
      server.close();
      await new Promise((resolve) => server.once('close', resolve));
    }
  });

  console.log(`\n=== version de escritorio: ${pass} PASS, ${fail} FAIL ===`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
