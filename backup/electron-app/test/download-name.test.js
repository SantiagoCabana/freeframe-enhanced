'use strict';
const assert = require('node:assert/strict');
const { safeFileName, suggestedFileName, FALLBACK_NAME } = require('../dist/main/features/freeframe/download-name');

assert.equal(suggestedFileName('mod 1 avicultura y gestion de granjas'), 'mod 1 avicultura y gestion de granjas.mp4');
assert.equal(suggestedFileName('Clase  2:  manejo/aves'), 'Clase 2 manejo aves.mp4');
assert.equal(safeFileName('informe\u0000final\u007f'), 'informe final');
assert.equal(safeFileName('reporte <final> "2026" | v2?'), 'reporte final 2026 v2');
assert.equal(safeFileName('  espacios  sobrantes  '), 'espacios sobrantes');
assert.equal(safeFileName('sin extension...'), 'sin extension');

// Windows rechaza estos nombres aunque sean texto valido.
for (const reserved of ['con', 'PRN', 'aux', 'NUL', 'com1', 'lpt9']) {
  assert.equal(safeFileName(reserved), FALLBACK_NAME, `${reserved} es un nombre reservado`);
}

// Nada de rutas: un nombre jamas puede escapar de la carpeta elegida.
for (const attempt of ['../../etc/passwd', '..\\..\\windows\\system32', '/absoluto/ruta', '..', '.']) {
  const result = safeFileName(attempt);
  assert(!result.includes('/') && !result.includes('\\'), `${attempt} pierde los separadores`);
  assert(result !== '.' && result !== '..', `${attempt} no queda como un salto de carpeta`);
}

for (const empty of ['', '   ', '...', null, undefined, 42, {}]) {
  assert.equal(safeFileName(empty), FALLBACK_NAME);
}

const long = safeFileName('a'.repeat(400));
assert(long.length <= 120 && long.length > 0, 'recorta los nombres larguisimos');
assert(suggestedFileName('a'.repeat(400)).endsWith('.mp4'));

console.log('download-name: PASS');
