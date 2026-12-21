'use strict';
const assert = require('node:assert/strict');
const { isNewer, parsePublished, isAllowedUrl } = require('../dist/main/features/updates/update-check');

// Comparacion numerica: el caso que rompe el orden alfabetico.
assert.equal(isNewer('1.0.10', '1.0.9'), true);
assert.equal(isNewer('1.0.9', '1.0.10'), false);
assert.equal(isNewer('1.10.0', '1.9.9'), true);
assert.equal(isNewer('2.0.0', '1.99.99'), true);
assert.equal(isNewer('1.0.6', '1.0.5'), true);
assert.equal(isNewer('1.0.5', '1.0.5'), false);
assert.equal(isNewer('1.0.4', '1.0.5'), false);

// Un formato que no cumple nunca dispara el aviso.
for (const pair of [['1.0', '1.0.5'], ['1.0.5', '1.0'], ['v1.0.6', '1.0.5'], ['1.0.6-beta', '1.0.5'], ['', '1.0.5'], ['1.0.6', '']]) {
  assert.equal(isNewer(pair[0], pair[1]), false, `no deberia comparar ${pair[0]} con ${pair[1]}`);
}

const drive = 'https://drive.google.com/drive/folders/15cHTvFUSnqIVMGHXBjJvalLVW332fKJs';
const parsed = parsePublished({ version: '1.0.6', url: drive, notes: '  Arregla   la\ndescarga  ' });
assert.deepEqual(parsed, { version: '1.0.6', url: drive, notes: 'Arregla la descarga' });
assert.equal(parsePublished({ version: '1.0.6', url: drive, notes: null }).notes, null);
assert.equal(parsePublished({ version: '1.0.6', url: 'https://docs.google.com/x' }).notes, null);
assert.equal(parsePublished({ version: '1.0.6', url: drive, notes: 'a'.repeat(400) }).notes.length, 280);

// Respuestas que no se pueden seguir: no se muestra aviso.
for (const payload of [
  null,
  'texto',
  42,
  {},
  { version: '1.0.6' },
  { url: drive },
  { version: '1.0', url: drive },
  { version: '1.0.6', url: 'https://evil.example/app.exe' },
  { version: '1.0.6', url: 'http://drive.google.com/x' },
  { version: '1.0.6', url: 'https://drive.google.com.evil.example/x' },
  { version: '1.0.6', url: 'file:///tmp/app.exe' },
  { version: 1.6, url: drive }
]) {
  assert.equal(parsePublished(payload), null, `deberia descartar ${JSON.stringify(payload)}`);
}

// Puerta final antes de abrir el navegador.
assert.equal(isAllowedUrl(drive), true);
assert.equal(isAllowedUrl('https://docs.google.com/document/d/x'), true);
assert.equal(isAllowedUrl('https://evil.example/app.exe'), false);
assert.equal(isAllowedUrl('http://drive.google.com/x'), false);
assert.equal(isAllowedUrl('https://drive.google.com.evil.example/x'), false);

// Releases de este repositorio, y de ningun otro.
const releases = 'https://github.com/SantiagoCabana/freeframe-enhanced/releases';
for (const url of [`${releases}/latest`, `${releases}/tag/desktop-v1.2.3`, `${releases}/latest/download/FreeFrame-Desktop.AppImage`]) {
  assert.equal(isAllowedUrl(url), true, url);
  assert.equal(parsePublished({ version: '1.2.3', url }).url, url);
}
for (const url of [
  'https://github.com/SantiagoCabana/otro/releases/latest',
  'https://github.com/SantiagoCabana/freeframe-enhanced',
  'https://github.com/SantiagoCabana/freeframe-enhanced/archive/main.zip',
  `${releases}/../../otro/releases`,
  `${releases}/latest?x=1`,
  'https://github.com.evil.example/SantiagoCabana/freeframe-enhanced/releases/latest',
  'http://github.com/SantiagoCabana/freeframe-enhanced/releases/latest',
  'https://user@github.com/SantiagoCabana/freeframe-enhanced/releases/latest'
]) {
  assert.equal(isAllowedUrl(url), false, url);
  assert.equal(parsePublished({ version: '1.2.3', url }), null, url);
}

console.log('update-check: PASS');
