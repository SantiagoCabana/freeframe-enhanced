'use strict';

const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freeframe-alert-config-'));
let encryptionAvailable = true;
const originalLoad = Module._load;
const configPath = require.resolve('../dist/main/core/config');
require.cache[configPath] = {
  id: configPath,
  filename: configPath,
  loaded: true,
  exports: { FREEFRAME_INGEST_URL: 'https://freeframe-ingest.example.test' },
  paths: []
};

Module._load = function patched(request, parent, isMain) {
  if (request === 'electron') {
    return {
      app: { getPath: () => tempDir },
      safeStorage: {
        isEncryptionAvailable: () => encryptionAvailable,
        encryptString: (value) => Buffer.from(`encrypted:${Buffer.from(value).toString('base64')}`),
        decryptString: (value) => {
          const encoded = value.toString().replace(/^encrypted:/, '');
          return Buffer.from(encoded, 'base64').toString('utf8');
        }
      }
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const config = require('../dist/main/core/alert-config');
Module._load = originalLoad;

try {
  const initial = config.status();
  assert.strictEqual(initial.configured, false, 'arranca sin configuración');
  assert.strictEqual(initial.encryptionAvailable, true, 'detecta el almacén seguro');
  assert.strictEqual(initial.url, config.DEFAULT_URL, 'propone el relay oficial por defecto');

  assert.throws(() => config.save({ token: 'corto' }), /32 caracteres/,
    'rechaza tokens débiles');
  assert.throws(() => config.save({ url: 'http://relay.test/alerts', token: 'x'.repeat(32) }), /HTTPS/,
    'rechaza relay sin TLS');

  const token = 'token-super-seguro-de-prueba-1234567890';
  const saved = config.save({ url: 'https://relay.test/alerts/critical', token });
  assert.strictEqual(saved.configured, true, 'guarda la configuración');
  assert.strictEqual(config.load().token, token, 'puede descifrar el token local');

  const storedPath = path.join(tempDir, config.FILE_NAME);
  const raw = fs.readFileSync(storedPath);
  assert(!raw.toString().includes(token), 'el archivo no contiene el token en texto plano');
  assert.strictEqual(fs.statSync(storedPath).mode & 0o777, 0o600, 'restringe permisos del archivo');

  const cleared = config.clear();
  assert.strictEqual(cleared.configured, false, 'elimina la configuración');
  assert(!fs.existsSync(storedPath), 'elimina el archivo cifrado');

  encryptionAvailable = false;
  assert.strictEqual(config.load(), null, 'sin cifrado no intenta leer credenciales');
  assert.strictEqual(config.status().encryptionAvailable, false, 'informa que el cifrado no está disponible');
  assert.throws(() => config.save({ token }), /almacenamiento seguro/,
    'nunca cae a almacenamiento en texto plano');

  console.log('alert-config: PASS');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
