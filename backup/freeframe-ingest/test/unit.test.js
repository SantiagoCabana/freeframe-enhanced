'use strict';

/**
 * Tests unitarios: validacion de rutas y verificacion de tokens.
 *
 * No necesitan Postgres ni red. La capa de datos se inyecta como objeto plano.
 */

const assert = require('assert');
const jwt = require('jsonwebtoken');

const paths = require('../src/paths');
const auth = require('../src/auth');
const config = require('../src/config');
const shared = require('../src/routes/shared');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${error.message}`);
  }
}

async function checkAsync(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${error.message}`);
  }
}

function rejects(fn, label) {
  let threw = false;
  try {
    fn();
  } catch {
    threw = true;
  }
  assert.ok(threw, `deberia rechazar: ${label}`);
}

// --- safeRelativePath --------------------------------------------------------

console.log('\nsafeRelativePath: rutas legitimas');

const LEGIT = [
  'master.m3u8',
  'thumbnail.jpg',
  '1080p/playlist.m3u8',
  '1080p/seg_000.ts',
  '720p/seg_123.ts',
  '480p/playlist.m3u8',
  '360p/seg_999.ts'
];

for (const path of LEGIT) {
  check(`acepta ${path}`, () => {
    assert.strictEqual(paths.safeRelativePath(path), path);
  });
}

console.log('\nsafeRelativePath: vectores de ataque');

const ATTACKS = [
  ['../../../etc/passwd.ts', 'traversal simple'],
  ['1080p/../../../../other.ts', 'traversal anidado'],
  ['/absolute/path.ts', 'ruta absoluta'],
  ['1080p\\seg_000.ts', 'backslash de Windows'],
  ['1080p//seg_000.ts', 'doble barra'],
  ['./master.m3u8', 'prefijo punto barra'],
  ['shell.php', 'extension php'],
  ['script.sh', 'extension sh'],
  ['.env', 'archivo de entorno'],
  ['master.m3u8.php', 'doble extension'],
  ['', 'cadena vacia'],
  ['a'.repeat(501) + '.ts', 'mas de 500 caracteres'],
  ['seg\u0000.ts', 'byte nulo'],
  ['seg 000.ts', 'espacio'],
  ['segmento_ñ.ts', 'acento'],
  ['$(whoami).ts', 'sustitucion de shell'],
  ['seg;rm -rf.ts', 'punto y coma'],
  ['sin_extension', 'sin extension'],
  ['..', 'solo dos puntos'],
  ['1080p/', 'termina en barra'],
  ['%2e%2e/seg.ts', 'traversal codificado'],
  ['seg_000.TS.exe', 'extension ejecutable']
];

for (const [path, label] of ATTACKS) {
  check(`rechaza ${label}`, () => rejects(() => paths.safeRelativePath(path), label));
}

console.log('\nsafeRelativePath: tipos no string');
check('rechaza null', () => rejects(() => paths.safeRelativePath(null), 'null'));
check('rechaza numero', () => rejects(() => paths.safeRelativePath(123), 'numero'));
check('rechaza objeto', () => rejects(() => paths.safeRelativePath({}), 'objeto'));

console.log('\ncontentTypeFor y buildPrefix');
check('m3u8 se sirve como playlist de Apple', () => {
  assert.strictEqual(
    paths.contentTypeFor('master.m3u8').contentType,
    'application/vnd.apple.mpegurl'
  );
});
check('m3u8 no se cachea', () => {
  assert.strictEqual(paths.contentTypeFor('master.m3u8').cacheControl, 'no-cache');
});
check('ts se sirve como mp2t', () => {
  assert.strictEqual(paths.contentTypeFor('1080p/seg_000.ts').contentType, 'video/mp2t');
});
check('ts se cachea un ano', () => {
  assert.strictEqual(paths.contentTypeFor('a/b.ts').cacheControl, 'max-age=31536000');
});
check('jpg se sirve como imagen', () => {
  assert.strictEqual(paths.contentTypeFor('thumbnail.jpg').contentType, 'image/jpeg');
});
check('buildPrefix replica el layout del worker', () => {
  assert.strictEqual(
    paths.buildPrefix('p1', 'a2', 'v3'),
    'processed/p1/a2/v3'
  );
});

// --- Verificacion de tokens --------------------------------------------------

const SECRET = 'secreto-de-prueba-no-usar-en-produccion';
const TEST_CONFIG = {
  jwtSecret: SECRET,
  jwtAlgorithm: 'HS256',
  userCacheSeconds: 60
};

const USER_ID = '11111111-1111-4111-8111-111111111111';

function fakeDb(user, role) {
  return {
    ROLE_RANK: { owner: 4, editor: 3, reviewer: 2, viewer: 1 },
    findActiveUser: async () => user,
    findMemberRole: async () => role
  };
}

const ACTIVE_USER = {
  id: USER_ID,
  email: 'test@example.com',
  name: 'Test',
  status: 'active',
  token_version: 1
};

function sign(payload, options = {}) {
  return jwt.sign(payload, SECRET, { algorithm: 'HS256', expiresIn: '15m', ...options });
}

function reqWith(token) {
  return { headers: { authorization: `Bearer ${token}` } };
}

async function rejectsAsync(fn, expectedStatus, label) {
  try {
    await fn();
    assert.fail(`deberia rechazar: ${label}`);
  } catch (error) {
    if (error.name === 'AssertionError') throw error;
    if (expectedStatus !== undefined) {
      assert.strictEqual(error.status, expectedStatus, `status esperado ${expectedStatus}, fue ${error.status}`);
    }
  }
}

(async () => {
  console.log('\nextractBearer');
  check('extrae el token', () => {
    assert.strictEqual(auth.extractBearer('Bearer abc123'), 'abc123');
  });
  check('acepta bearer en minusculas', () => {
    assert.strictEqual(auth.extractBearer('bearer abc123'), 'abc123');
  });
  check('rechaza sin esquema', () => {
    assert.strictEqual(auth.extractBearer('abc123'), null);
  });
  check('rechaza header ausente', () => {
    assert.strictEqual(auth.extractBearer(undefined), null);
  });

  console.log('\nauthenticate');

  await checkAsync('acepta un access token valido', async () => {
    auth.clearCache();
    const token = sign({ sub: USER_ID, type: 'access', ver: 1 });
    const user = await auth.authenticate(reqWith(token), TEST_CONFIG, fakeDb(ACTIVE_USER, 'editor'));
    assert.strictEqual(user.id, USER_ID);
  });

  await checkAsync('rechaza sin header (401)', async () => {
    auth.clearCache();
    await rejectsAsync(
      () => auth.authenticate({ headers: {} }, TEST_CONFIG, fakeDb(ACTIVE_USER, 'editor')),
      401, 'sin header'
    );
  });

  await checkAsync('rechaza token expirado (401)', async () => {
    auth.clearCache();
    const token = jwt.sign({ sub: USER_ID, type: 'access', ver: 1 }, SECRET, { expiresIn: '-1h' });
    await rejectsAsync(
      () => auth.authenticate(reqWith(token), TEST_CONFIG, fakeDb(ACTIVE_USER, 'editor')),
      401, 'expirado'
    );
  });

  await checkAsync('rechaza un refresh token (401)', async () => {
    auth.clearCache();
    const token = sign({ sub: USER_ID, type: 'refresh', ver: 1 });
    await rejectsAsync(
      () => auth.authenticate(reqWith(token), TEST_CONFIG, fakeDb(ACTIVE_USER, 'editor')),
      401, 'tipo refresh'
    );
  });

  await checkAsync('rechaza firma con otro secreto (401)', async () => {
    auth.clearCache();
    const token = jwt.sign({ sub: USER_ID, type: 'access', ver: 1 }, 'otro-secreto', { expiresIn: '15m' });
    await rejectsAsync(
      () => auth.authenticate(reqWith(token), TEST_CONFIG, fakeDb(ACTIVE_USER, 'editor')),
      401, 'firma invalida'
    );
  });

  await checkAsync('rechaza algoritmo none (401)', async () => {
    auth.clearCache();
    const token = jwt.sign({ sub: USER_ID, type: 'access', ver: 1 }, '', { algorithm: 'none' });
    await rejectsAsync(
      () => auth.authenticate(reqWith(token), TEST_CONFIG, fakeDb(ACTIVE_USER, 'editor')),
      401, 'algoritmo none'
    );
  });

  await checkAsync('rechaza token_version desactualizado (401)', async () => {
    auth.clearCache();
    const token = sign({ sub: USER_ID, type: 'access', ver: 1 });
    const rotated = { ...ACTIVE_USER, token_version: 2 };
    await rejectsAsync(
      () => auth.authenticate(reqWith(token), TEST_CONFIG, fakeDb(rotated, 'editor')),
      401, 'ver viejo'
    );
  });

  await checkAsync('rechaza usuario desactivado (401)', async () => {
    auth.clearCache();
    const token = sign({ sub: USER_ID, type: 'access', ver: 1 });
    // findActiveUser filtra los desactivados y devuelve null.
    await rejectsAsync(
      () => auth.authenticate(reqWith(token), TEST_CONFIG, fakeDb(null, 'editor')),
      401, 'usuario desactivado'
    );
  });

  await checkAsync('rechaza token sin sub (401)', async () => {
    auth.clearCache();
    const token = sign({ type: 'access', ver: 1 });
    await rejectsAsync(
      () => auth.authenticate(reqWith(token), TEST_CONFIG, fakeDb(ACTIVE_USER, 'editor')),
      401, 'sin sub'
    );
  });

  await checkAsync('asume ver=1 si el claim falta', async () => {
    auth.clearCache();
    const token = sign({ sub: USER_ID, type: 'access' });
    const user = await auth.authenticate(reqWith(token), TEST_CONFIG, fakeDb(ACTIVE_USER, 'editor'));
    assert.strictEqual(user.id, USER_ID);
  });

  await checkAsync('cachea el usuario entre llamadas', async () => {
    auth.clearCache();
    let calls = 0;
    const counting = {
      ROLE_RANK: { owner: 4, editor: 3, reviewer: 2, viewer: 1 },
      findActiveUser: async () => { calls += 1; return ACTIVE_USER; },
      findMemberRole: async () => 'editor'
    };
    const token = sign({ sub: USER_ID, type: 'access', ver: 1 });
    await auth.authenticate(reqWith(token), TEST_CONFIG, counting);
    await auth.authenticate(reqWith(token), TEST_CONFIG, counting);
    await auth.authenticate(reqWith(token), TEST_CONFIG, counting);
    assert.strictEqual(calls, 1, `esperaba 1 consulta, hubo ${calls}`);
  });

  console.log('\nrequireProjectRole');

  await checkAsync('owner pasa el minimo de editor', async () => {
    const role = await auth.requireProjectRole('p1', ACTIVE_USER, 'editor', fakeDb(ACTIVE_USER, 'owner'));
    assert.strictEqual(role, 'owner');
  });

  await checkAsync('editor pasa el minimo de editor', async () => {
    const role = await auth.requireProjectRole('p1', ACTIVE_USER, 'editor', fakeDb(ACTIVE_USER, 'editor'));
    assert.strictEqual(role, 'editor');
  });

  await checkAsync('reviewer no alcanza (403)', async () => {
    await rejectsAsync(
      () => auth.requireProjectRole('p1', ACTIVE_USER, 'editor', fakeDb(ACTIVE_USER, 'reviewer')),
      403, 'reviewer'
    );
  });

  await checkAsync('viewer no alcanza (403)', async () => {
    await rejectsAsync(
      () => auth.requireProjectRole('p1', ACTIVE_USER, 'editor', fakeDb(ACTIVE_USER, 'viewer')),
      403, 'viewer'
    );
  });

  await checkAsync('no miembro es rechazado (403)', async () => {
    await rejectsAsync(
      () => auth.requireProjectRole('p1', ACTIVE_USER, 'editor', fakeDb(ACTIVE_USER, null)),
      403, 'no miembro'
    );
  });

  // --- Validacion de cuerpos -------------------------------------------------

  console.log('\nvalidacion de cuerpos');

  check('requireUuid acepta un uuid v4', () => {
    assert.strictEqual(shared.requireUuid(USER_ID, 'x'), USER_ID);
  });
  check('requireUuid rechaza texto suelto', () => {
    rejects(() => shared.requireUuid('no-es-uuid', 'x'), 'texto');
  });
  check('requireUuid rechaza inyeccion SQL', () => {
    rejects(() => shared.requireUuid("' OR 1=1--", 'x'), 'sqli');
  });
  check('requireInt respeta el maximo', () => {
    rejects(() => shared.requireInt(99999999, 'x', { min: 1, max: 100 }), 'sobre el maximo');
  });
  check('requireInt rechaza decimales', () => {
    rejects(() => shared.requireInt(1.5, 'x'), 'decimal');
  });
  check('requireString respeta el largo maximo', () => {
    rejects(() => shared.requireString('a'.repeat(300), 'x', 255), 'largo');
  });
  check('optionalUuid acepta ausencia', () => {
    assert.strictEqual(shared.optionalUuid(undefined, 'x'), null);
  });

  // --- Configuracion ---------------------------------------------------------

  console.log('\nconfiguracion');

  check('falla si faltan variables', () => {
    rejects(() => config.load({}), 'entorno vacio');
  });

  check('carga con el minimo necesario', () => {
    const loaded = config.load({
      DATABASE_URL: 'postgresql://u:p@h:5432/d',
      JWT_SECRET: 'x',
      S3_BUCKET: 'b',
      S3_ENDPOINT: 'https://e',
      S3_ACCESS_KEY: 'k',
      S3_SECRET_KEY: 's'
    });
    assert.strictEqual(loaded.port, 8100);
    assert.strictEqual(loaded.s3.region, 'auto');
    assert.strictEqual(loaded.jwtAlgorithm, 'HS256');
  });

  check('nombra la variable que falta', () => {
    try {
      config.load({ DATABASE_URL: 'x' });
      assert.fail('deberia lanzar');
    } catch (error) {
      assert.ok(error.message.includes('JWT_SECRET'), error.message);
    }
  });

  // --- Version de escritorio -------------------------------------------------

  console.log('\nversion de escritorio');

  check('sin variable no anuncia nada', () => {
    assert.strictEqual(config.loadDesktopVersion({}), null);
    assert.strictEqual(config.loadDesktopVersion({ DESKTOP_LATEST_VERSION: '   ' }), null);
  });

  check('acepta la version y el enlace del Drive', () => {
    const published = config.loadDesktopVersion({
      DESKTOP_LATEST_VERSION: '1.0.6',
      DESKTOP_DOWNLOAD_URL: 'https://drive.google.com/drive/folders/abc'
    });
    assert.strictEqual(published.version, '1.0.6');
    assert.strictEqual(published.downloadUrl, 'https://drive.google.com/drive/folders/abc');
    assert.strictEqual(published.notes, null);
  });

  check('rechaza versiones mal escritas', () => {
    for (const version of ['1.0', 'v1.0.6', '1.0.6-beta', '1.0.6.1', 'ultima']) {
      rejects(() => config.loadDesktopVersion({
        DESKTOP_LATEST_VERSION: version,
        DESKTOP_DOWNLOAD_URL: 'https://drive.google.com/drive/folders/abc'
      }), `version ${version}`);
    }
  });

  check('exige el enlace de descarga', () => {
    rejects(() => config.loadDesktopVersion({ DESKTOP_LATEST_VERSION: '1.0.6' }), 'sin enlace');
  });

  check('rechaza enlaces fuera de Drive', () => {
    for (const url of ['https://evil.example/app.exe', 'http://drive.google.com/x',
      'https://drive.google.com.evil.example/x', 'file:///tmp/app.exe']) {
      rejects(() => config.loadDesktopVersion({
        DESKTOP_LATEST_VERSION: '1.0.6',
        DESKTOP_DOWNLOAD_URL: url
      }), `enlace ${url}`);
    }
  });

  check('limpia y recorta las notas', () => {
    const published = config.loadDesktopVersion({
      DESKTOP_LATEST_VERSION: '1.0.6',
      DESKTOP_DOWNLOAD_URL: 'https://docs.google.com/x',
      DESKTOP_RELEASE_NOTES: `  Avisa de\nversiones\tnuevas.  ${'largo '.repeat(100)}`
    });
    assert.ok(!/[\n\t]/.test(published.notes), published.notes);
    assert.ok(published.notes.startsWith('Avisa de versiones nuevas.'), published.notes);
    assert.ok(published.notes.length <= 280, String(published.notes.length));
  });

  check('load expone la version publicada', () => {
    const base = {
      DATABASE_URL: 'postgresql://u:p@h:5432/d',
      JWT_SECRET: 'x',
      S3_BUCKET: 'b',
      S3_ENDPOINT: 'https://e',
      S3_ACCESS_KEY: 'k',
      S3_SECRET_KEY: 's'
    };
    assert.strictEqual(config.load(base).desktopVersion, null);
    const loaded = config.load({
      ...base,
      DESKTOP_LATEST_VERSION: '1.0.6',
      DESKTOP_DOWNLOAD_URL: 'https://drive.google.com/drive/folders/abc'
    });
    assert.strictEqual(loaded.desktopVersion.version, '1.0.6');
  });

  console.log(`\n=== unitarios: ${passed} PASS, ${failed} FAIL ===`);
  process.exit(failed === 0 ? 0 : 1);
})();
