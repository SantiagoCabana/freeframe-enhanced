'use strict';

const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3u8-logs-'));
const docsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3u8-docs-'));
const revealed = [];
const originalLoad = Module._load;
Module._load = function patched(request, parent, isMain) {
  if (request === 'electron') {
    return {
      app: { getPath: (name) => (name === 'documents' ? docsDir : tempDir) },
      shell: { showItemInFolder: async (target) => { revealed.push(target); } }
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const activityLog = require('../dist/main/core/activity-log');
Module._load = originalLoad;

const textFile = activityLog.errorTextPath();

/** Lista los .txt que quedaron en la carpeta del reporte legible. */
function textFilesInFolder() {
  try {
    return fs.readdirSync(path.dirname(textFile)).sort();
  } catch {
    return [];
  }
}

// --- Registro estructurado --------------------------------------------------

activityLog.info('Aplicación', 'Evento normal');
activityLog.error('Subidas', 'Falló', 'https://host/path?token=secret&key=value');
activityLog.error('Subidas', 'Falló', 'https://host/path?token=secret&key=value');

const entries = activityLog.list();
const errors = activityLog.listErrors();
assert.strictEqual(entries.length, 2, 'deduplica eventos iguales cercanos');
assert.strictEqual(errors.length, 1, 'el archivo de errores solo contiene errores');
assert(!errors[0].detail.includes('secret'), 'sanea tokens en URLs');
assert(!errors[0].detail.includes('value'), 'sanea todos los parámetros sensibles');

// --- Reporte legible: contenido --------------------------------------------

assert.strictEqual(path.basename(textFile), 'errores.txt', 'el reporte legible se llama errores.txt');
assert.strictEqual(path.basename(path.dirname(textFile)), 'FreeFrame-desktop', 'vive en Documentos/FreeFrame-desktop');
assert(fs.existsSync(textFile), 'un error crea el reporte legible');

let text = fs.readFileSync(textFile, 'utf8');
assert(text.includes('Falló'), 'el reporte incluye el mensaje del error');
assert(text.includes('ERROR'), 'el reporte etiqueta el nivel en texto');
assert(!text.includes('secret'), 'el reporte legible también sanea tokens');
assert(!text.includes('{"id"'), 'el reporte legible no es JSON');

// Solo error/critical se reflejan: info, success y warning se quedan en el
// registro estructurado.
activityLog.info('Aplicación', 'Todo bien');
activityLog.success('Subidas', 'Video publicado');
activityLog.warning('Conversión', 'Códec poco común');
text = fs.readFileSync(textFile, 'utf8');
assert(!text.includes('Todo bien'), 'no refleja eventos informativos');
assert(!text.includes('Video publicado'), 'no refleja eventos de éxito');
assert(!text.includes('Códec poco común'), 'no refleja advertencias');

activityLog.critical('FreeFrame', 'Incidente crítico detectado', 'cinco fallas seguidas');
text = fs.readFileSync(textFile, 'utf8');
assert(text.includes('CRÍTICO'), 'sí refleja los eventos críticos');
assert(text.includes('Incidente crítico detectado'), 'incluye el mensaje crítico');

// El contexto saneado se aplana a texto legible, no se serializa como JSON.
activityLog.error('Subidas', 'Falló con contexto', 'sin respuesta', {
  archivo: 'clase-01.mp4',
  intento: 3,
  url: 'https://host/x?key=abc123'
});
text = fs.readFileSync(textFile, 'utf8');
assert(text.includes('archivo: clase-01.mp4'), 'aplana el contexto a clave: valor');
assert(text.includes('intento: 3'), 'conserva los valores numéricos del contexto');
assert(!text.includes('abc123'), 'sanea también las URLs del contexto');

// --- Reporte legible: un solo archivo, acotado ------------------------------

assert.deepStrictEqual(textFilesInFolder(), ['errores.txt'], 'solo existe un archivo en la carpeta');

// Se fuerza el desborde muy por encima del tope para comprobar el recorte.
const filler = 'x'.repeat(2000);
for (let i = 0; i < 600; i += 1) {
  activityLog.error('Carga', `Error numero ${i}`, `${filler} ${i}`);
}

const stats = fs.statSync(textFile);
assert(stats.size <= activityLog.TEXT_MAX_BYTES, `el reporte queda dentro del tope (${stats.size})`);
assert.deepStrictEqual(
  textFilesInFolder(),
  ['errores.txt'],
  'el recorte no genera archivos rotados ni copias previas'
);

text = fs.readFileSync(textFile, 'utf8');
assert(text.startsWith('# Errores de FreeFrame-desktop'), 'el encabezado sobrevive al recorte');
assert(text.includes('Error numero 599'), 'conserva los errores más recientes');
assert(!text.includes('Error numero 0\n'), 'descarta los errores más antiguos');
assert(!/^\s*x{50}/m.test(text.split('\n').find((line) => line.startsWith('[')) || '[' ),
  'no deja una entrada cortada a la mitad al inicio');

const firstEntryLine = text.split('\n').find((line) => line.startsWith('['));
assert(firstEntryLine, 'tras recortar, la primera entrada empieza en su encabezado');

// --- Revelar y limpiar ------------------------------------------------------

(async () => {
  const shown = await activityLog.openErrorFile();
  assert.strictEqual(shown, textFile, '"Ver archivo de errores" revela el TXT legible');
  assert.strictEqual(revealed[revealed.length - 1], textFile, 'se lo pasa al explorador de archivos');
  assert(!shown.endsWith('.jsonl'), 'no revela el registro estructurado');

  assert.strictEqual(activityLog.clear(), true);
  assert.deepStrictEqual(activityLog.list(), []);
  assert(fs.existsSync(textFile), 'limpiar vacía el reporte pero conserva el archivo');
  assert(!fs.readFileSync(textFile, 'utf8').includes('Error numero'), 'limpiar borra el contenido previo');
  assert.deepStrictEqual(textFilesInFolder(), ['errores.txt'], 'limpiar tampoco deja archivos extra');

  fs.rmSync(tempDir, { recursive: true, force: true });
  fs.rmSync(docsDir, { recursive: true, force: true });
  console.log('activity-log: PASS');
})();
