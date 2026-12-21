'use strict';

const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freeframe-session-'));
let encryptionAvailable = true;
const originalLoad = Module._load;

const safeStorage = {
  isEncryptionAvailable: () => encryptionAvailable,
  encryptString: (value) => Buffer.from(`encrypted:${Buffer.from(value).toString('base64')}`),
  decryptString: (value) => {
    const encoded = value.toString().replace(/^encrypted:/, '');
    return Buffer.from(encoded, 'base64').toString('utf8');
  }
};

Module._load = function patched(request, parent, isMain) {
  if (request === 'electron') {
    return { app: { getPath: () => tempDir }, safeStorage };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const session = require('../dist/main/features/freeframe/session');
Module._load = originalLoad;

try {
  assert.strictEqual(session.get(), null, 'arranca sin sesión');
  assert.strictEqual(session.canEncrypt(), true, 'detecta almacenamiento seguro');

  const original = {
    baseUrl: 'https://api.example',
    ingestUrl: 'https://ingest.example',
    email: 'persona@example.com',
    accessToken: 'access-original',
    refreshToken: 'refresh-original'
  };
  assert.strictEqual(session.save(original), true, 'guarda una sesión cifrada');
  const storedPath = session.sessionPath();
  const raw = fs.readFileSync(storedPath);
  assert(!raw.toString().includes(original.accessToken), 'el token no queda en texto plano');
  assert.strictEqual(fs.statSync(storedPath).mode & 0o777, 0o600, 'restringe permisos');

  session.resetCache();
  assert.deepStrictEqual(session.get(), original, 'recupera la sesión desde disco');
  const renewed = session.updateTokens({ accessToken: 'access-renovado' });
  assert.strictEqual(renewed.accessToken, 'access-renovado', 'actualiza access token');
  assert.strictEqual(renewed.refreshToken, 'refresh-original', 'conserva refresh token si no rota');

  session.clear();
  assert.strictEqual(session.get(), null, 'limpia memoria y disco');
  assert(!fs.existsSync(storedPath), 'elimina el archivo cifrado');

  fs.writeFileSync(storedPath, safeStorage.encryptString(JSON.stringify({ accessToken: 'incompleto' })));
  session.resetCache();
  assert.strictEqual(session.get(), null, 'descarta una sesión cifrada incompleta');

  encryptionAvailable = false;
  assert.strictEqual(session.save(original), false, 'sin cifrado no persiste credenciales');
  assert.strictEqual(session.get().accessToken, original.accessToken, 'mantiene la sesión solo en memoria');

  console.log('session: PASS');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
