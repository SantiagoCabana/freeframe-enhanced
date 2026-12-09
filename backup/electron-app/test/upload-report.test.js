'use strict';

const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const docsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3u8-subidas-'));
const revealed = [];

/**
 * Repositorio de mentira, en memoria.
 *
 * El informe se prueba sin SQLite a proposito: lo que aqui importa es el texto
 * que acaba en el archivo y la regla de un solo archivo, no el SQL.
 */
const rows = new Map();
function nowIso() { return new Date().toISOString(); }
const fakeRepo = {
  open(jobId, seed) {
    const existing = rows.get(jobId);
    if (existing) {
      existing.attempts += 1;
      existing.outcome = null;
      existing.error = null;
      existing.writtenAt = null;
      return existing;
    }
    const row = {
      jobId,
      videoId: seed.videoId ?? null,
      label: seed.label,
      title: seed.title ?? null,
      sourcePath: seed.sourcePath ?? null,
      convertStartedAt: null,
      convertEndedAt: null,
      convertReused: false,
      uploadStartedAt: null,
      uploadEndedAt: null,
      attempts: 1,
      outcome: null,
      error: null,
      backendId: null,
      backendLabel: null,
      profile: null,
      cpuBudget: null,
      accelerated: null,
      usedCopy: null,
      totalFiles: null,
      totalBytes: null,
      writtenAt: null,
      createdAt: nowIso(),
      updatedAt: nowIso()
    };
    rows.set(jobId, row);
    return row;
  },
  get(jobId) { return rows.get(jobId) ?? null; },
  update(jobId, changes) {
    const row = rows.get(jobId);
    if (!row) return null;
    for (const [key, value] of Object.entries(changes)) {
      if (value !== undefined) row[key] = value;
    }
    row.updatedAt = nowIso();
    return row;
  },
  listUnwritten() {
    return [...rows.values()].filter((row) => row.outcome !== null && row.writtenAt === null);
  },
  closeInterrupted() {
    let count = 0;
    for (const row of rows.values()) {
      if (row.outcome === null) {
        row.outcome = 'interrupted';
        row.error = 'La aplicación se cerró antes de terminar.';
        count += 1;
      }
    }
    return count;
  },
  pruneWritten() { return 0; }
};

const originalLoad = Module._load;
Module._load = function patched(request, parent, isMain) {
  if (request === 'electron') {
    return {
      app: { getPath: (name) => (name === 'documents' ? docsDir : docsDir) },
      shell: { showItemInFolder: async (target) => { revealed.push(target); } }
    };
  }
  if (request.endsWith('upload-reports.repo')) return fakeRepo;
  return originalLoad.call(this, request, parent, isMain);
};

const report = require('../dist/main/features/publication/upload-report');
Module._load = originalLoad;

const target = report.reportPath();

/** Lista lo que quedo en la carpeta: debe ser siempre un solo archivo. */
function filesInFolder() {
  try {
    return fs.readdirSync(path.dirname(target)).sort();
  } catch {
    return [];
  }
}

function readReport() {
  try {
    return fs.readFileSync(target, 'utf8');
  } catch {
    return '';
  }
}

// --- Las cuatro marcas de una subida completa -------------------------------

report.openJob('job-1', { label: 'Modulo 1.mp4', sourcePath: '/videos/Modulo 1.mp4' });
report.markConvertStart('job-1');
rows.get('job-1').convertStartedAt = '2026-11-07T10:00:00.000Z';
report.markConvertEnd('job-1', {
  videoId: 7,
  reused: false,
  backendId: 'nvenc',
  backendLabel: 'NVIDIA NVENC (h264_nvenc)',
  usedCopy: false,
  profile: 'turbo',
  cpuBudget: 8,
  accelerated: true
});
rows.get('job-1').convertEndedAt = '2026-11-07T10:02:00.000Z';
report.markUploadStart('job-1');
rows.get('job-1').uploadStartedAt = '2026-11-07T10:02:10.000Z';
report.markDone('job-1', { totalFiles: 152, totalBytes: 524288000 });

const first = readReport();
assert(first.includes('Video: Modulo 1.mp4'), 'el nombre del video va en su propia linea');
assert(/\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\]\n/.test(first), 'la fecha va sola en la cabecera');
assert(first.includes('Conversion:'), 'registra las marcas de conversion');
assert(first.includes('Subida:'), 'registra las marcas de subida');
assert(first.includes('2 min'), 'calcula cuanto duro la conversion');
assert(
  first.includes('Recursos: NVIDIA NVENC (h264_nvenc) \u00b7 acelerado por hardware'
    + ' \u00b7 perfil turbo \u00b7 8 hilos de CPU'),
  'la tarjeta de video y los hilos de CPU van en un solo renglon de recursos'
);
assert(!first.includes('Codificador:'), 'el codificador ya no tiene renglon aparte');
assert(!first.includes('Velocidad:'), 'la velocidad se retiro del informe');
assert(!first.includes('Enviado:'), 'los archivos y bytes enviados se retiraron');
assert(!first.includes('Origen:'), 'la ruta de origen se retiro');
assert(!first.includes('Titulo:'), 'el titulo se retiro: el nombre del video ya esta arriba');
assert(first.includes('Resultado: subida completada'), 'cierra con el resultado');
assert(rows.get('job-1').writtenAt !== null, 'marca el renglon como ya publicado');
assert.deepStrictEqual(filesInFolder(), ['subidas.txt'], 'solo existe un archivo en la carpeta');

/** Cuenta renglones de un video: solo las cabeceras de bloque, no las menciones. */
function countEntries(text, label) {
  return text.split(`  Video: ${label}\n`).length - 1;
}

/** Devuelve el ultimo bloque de un video, para no mirar los renglones vecinos. */
function lastEntry(text, label) {
  const blocks = text.split('\n\n').filter((block) => block.includes(`  Video: ${label}\n`));
  return blocks[blocks.length - 1] ?? '';
}

// Publicar dos veces el mismo renglon no lo duplica en el archivo.
report.markDone('job-1', { totalFiles: 152, totalBytes: 524288000 });
assert.strictEqual(
  countEntries(readReport(), 'Modulo 1.mp4'),
  1,
  'un renglon ya publicado no se escribe otra vez'
);

// --- Conversion reutilizada: no inventa un tiempo ---------------------------

report.openJob('job-2', { label: 'Modulo 2.mp4' });
report.markConvertStart('job-2');
report.markConvertEnd('job-2', { videoId: 9, reused: true, backendId: 'cache', backendLabel: 'Conversión local reutilizada' });
report.markUploadStart('job-2');
rows.get('job-2').uploadStartedAt = '2026-11-07T11:00:00.000Z';
report.markDone('job-2', { totalFiles: 10, totalBytes: 2048 });

const reusedText = lastEntry(readReport(), 'Modulo 2.mp4');
assert(reusedText.includes('Conversion: reutilizada'), 'avisa de que no hubo conversion');
assert.strictEqual(rows.get('job-2').convertStartedAt, null, 'borra la marca de inicio al reutilizar');

// --- Conversion que fallo sin llegar a subir --------------------------------

report.openJob('job-3', { label: 'Roto.mp4' });
report.markConvertStart('job-3');
report.markError('job-3', 'FFmpeg termino con codigo 1 en https://host/x?token=secreto');

const failed = lastEntry(readReport(), 'Roto.mp4');
assert(failed.includes('Roto.mp4'), 'una conversion fallida tambien entra en el informe');
assert(failed.includes('Subida: no se llego a iniciar'), 'deja claro que nunca se publico');
assert(failed.includes('Resultado: fallo'), 'marca el resultado como fallo');
assert(!failed.includes('secreto'), 'oculta los tokens de las URLs');
assert(failed.includes('[PARAMETROS OCULTOS]'), 'deja la marca de que algo se oculto');

// --- Reintentos: un renglon por video, con su cuenta ------------------------

report.openJob('job-3', { label: 'Roto.mp4' });
assert.strictEqual(rows.get('job-3').attempts, 2, 'un reintento suma un intento al mismo renglon');
report.markConvertStart('job-3');
rows.get('job-3').convertStartedAt = '2026-11-07T12:00:00.000Z';
report.markConvertEnd('job-3', { videoId: 11, reused: false, backendId: 'cpu', backendLabel: 'CPU (libx264)', accelerated: false });
rows.get('job-3').convertEndedAt = '2026-11-07T12:05:00.000Z';
report.markUploadStart('job-3');
rows.get('job-3').uploadStartedAt = '2026-11-07T12:05:05.000Z';
report.markDone('job-3', { totalFiles: 80, totalBytes: 1048576 });

const retried = readReport();
assert(retried.includes('Intentos: 2'), 'el informe dice cuantos intentos hubo');
assert(retried.includes('por CPU'), 'distingue una conversion sin aceleracion');
assert.strictEqual(
  countEntries(retried, 'Roto.mp4'),
  2,
  'el fallo y el reintento logrado quedan como dos renglones del mismo video'
);

// --- Cancelado --------------------------------------------------------------

report.openJob('job-4', { label: 'Cancelado.mp4' });
report.markConvertStart('job-4');
report.markCancelled('job-4');
assert(readReport().includes('Resultado: cancelado'), 'registra las cancelaciones');

// --- Cierre brusco: lo que quedo a medias se publica al arrancar ------------

report.openJob('job-5', { label: 'Cortado.mp4' });
report.markConvertStart('job-5');
rows.get('job-5').convertStartedAt = '2026-11-07T13:00:00.000Z';
report.markUploadStart('job-5');
rows.get('job-5').uploadStartedAt = '2026-11-07T13:04:00.000Z';

const flushed = report.flushPending();
assert.strictEqual(flushed, 1, 'vuelca el renglon que habia quedado abierto');
const afterFlush = readReport();
assert(afterFlush.includes('Cortado.mp4'), 'el trabajo cortado no se pierde');
assert(afterFlush.includes('interrumpido'), 'lo marca como interrumpido');
assert(afterFlush.includes('Subida: empezo'), 'conserva la marca de inicio que si llego a sellarse');

// --- Un solo archivo, con recorte por el principio --------------------------

for (let i = 0; i < 700; i += 1) {
  const id = `relleno-${i}`;
  report.openJob(id, { label: `Relleno ${i} ${'x'.repeat(900)}.mp4` });
  report.markConvertStart(id);
  report.markUploadStart(id);
  report.markDone(id, { totalFiles: 10, totalBytes: 1024 });
}

const big = readReport();
assert(
  Buffer.byteLength(big, 'utf8') <= report.TEXT_MAX_BYTES,
  'el archivo nunca pasa del tope'
);
assert(big.startsWith('# Subidas de FreeFrame-desktop'), 'la cabecera sobrevive al recorte');
assert(big.includes('se recortaron las subidas mas antiguas'), 'avisa de que recorto');
assert(!big.includes('Modulo 1.mp4'), 'lo mas antiguo es lo que se va');
assert(big.includes('Relleno 699'), 'lo mas reciente se conserva');
assert.deepStrictEqual(filesInFolder(), ['subidas.txt'], 'sigue habiendo un solo archivo');

const bodyStart = big.slice(big.indexOf('\n\n') + 2);
assert(bodyStart.startsWith('['), 'tras recortar, el cuerpo empieza en un renglon entero');

// --- Abrir el archivo -------------------------------------------------------

(async () => {
  const opened = await report.openReportFile();
  assert.strictEqual(opened, target, 'devuelve la ruta del archivo de subidas');
  assert(revealed.includes(target), 'pide al sistema que lo muestre en su carpeta');
  assert.deepStrictEqual(filesInFolder(), ['subidas.txt'], 'abrirlo no crea archivos extra');

  fs.rmSync(docsDir, { recursive: true, force: true });
  console.log('upload-report: PASS');
})();
