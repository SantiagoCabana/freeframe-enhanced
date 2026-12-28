'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const cp = require('node:child_process');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'download-test-'));
const fixture = path.join(root, 'source.ts');
cp.execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','color=size=160x90:rate=25','-t','2','-c:v','libx264','-f','mpegts',fixture]);
const bytes = fs.readFileSync(fixture);
const originalLoad = Module._load;
const originalFetch = global.fetch;
let destination = path.join(root, 'result.mp4');
let mode = 'ok';
// Lo que el dialogo propone y lo que la cola recibe: ambos se comprueban abajo.
const proposals = [];
const broadcasts = [];
const preferences = new Map();
// 'relative' reproduce el master antiguo; 'absolute' el proxy que reescribe las
// referencias a un almacenamiento externo con URL prefirmada, que es el caso que
// rompia la descarga en produccion.
let layout = 'relative';
const requests = [];
const logs = [];
const logger = {};
for (const level of ['info','success','warning','error','critical']) {
  logger[level] = (source, message, detail, context) => { logs.push({ level, source, message, detail, context }); };
}
Module._load = function (id, parent, main) {
  if (id === 'electron') {
    return {
      dialog: { showSaveDialog: async (options) => { proposals.push(options.defaultPath); return { filePath: destination, canceled: false }; } },
      app: { getPath: () => root },
      shell: { showItemInFolder() {} },
      BrowserWindow: { getAllWindows: () => [{
        isDestroyed: () => false,
        webContents: { send: (channel, payload) => { broadcasts.push({ channel, payload }); } }
      }] }
    };
  }
  if (parent?.filename.endsWith('download-log.js') && id === '../../core/activity-log') return logger;
  if (parent?.filename.endsWith('download.service.js')) {
    if (id === '../../core/db/preferences.repo') {
      return { get: (key, fallback) => (preferences.has(key) ? preferences.get(key) : fallback), set: (key, value) => { preferences.set(key, value); } };
    }
    if (id === './api') return { getAssetStream: async () => ({ url: '/stream/hls/a/master.m3u8?token=secreto' }) };
    if (id === './session') return { get: () => ({ baseUrl: 'https://video.example' }) };
    if (id === '../../core/power-guard') return { retain() {}, release() {} };
    // Se conserva el stderr de FFmpeg: la verificacion lee la linea Duration.
    if (id === '../../core/ffmpeg/runner') {
      return { runFfmpeg: async (args) => {
        const result = cp.spawnSync('ffmpeg', args, { encoding: 'utf8' });
        return { success: result.status === 0, stderr: result.stderr || '' };
      }, killProcess() {} };
    }
  }
  return originalLoad.call(this, id, parent, main);
};
const MASTERS = {
  relative: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100000,RESOLUTION=160x90\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360\nhigh.m3u8',
  absolute: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100000,RESOLUTION=160x90\nhttps://cdn.example/processed/p/a/v/low.m3u8?X-Amz-Signature=abc\n'
    + '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360\nhttps://cdn.example/processed/p/a/v/high.m3u8?X-Amz-Signature=abc'
};
const MEDIA = {
  relative: '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nsegment.ts\n#EXT-X-ENDLIST',
  absolute: '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nhttps://cdn.example/processed/p/a/v/segment.ts?X-Amz-Signature=abc\n#EXT-X-ENDLIST'
};
global.fetch = async (url) => {
  const target = String(url);
  requests.push(target);
  if (target.includes('master.m3u8')) return new Response(MASTERS[layout]);
  if (target.includes('low.m3u8')) return new Response(MEDIA[layout]);
  if (mode === 'reject') return new Response('', { status: 403 });
  if (mode === 'redirect') return new Response('', { status: 302, headers: { location: 'https://otro.example/a.ts' } });
  if (mode === 'slow') await new Promise(resolve => setTimeout(resolve, 100));
  return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
};
// La cola devuelve una lista: cada espera mira su propia fila.
async function wait(service, id) {
  for (let i=0; i<500; i++) {
    const row = service.snapshot().find((job) => job.id === id);
    if (row && ['done','error','cancelled'].includes(row.phase)) return row;
    await new Promise(resolve => setTimeout(resolve,10));
  }
  throw new Error('download did not finish');
}
async function run(service, quality, name) {
  const started = await service.start('asset', quality, name);
  return wait(service, started.id);
}
function logged(level, pattern) {
  return logs.some((entry) => entry.level === level && pattern.test(`${entry.message} ${entry.detail || ''} ${JSON.stringify(entry.context || {})}`));
}
(async () => {
  try {
    const service = require('../dist/main/features/freeframe/download.service');
    assert.equal((await service.qualities('asset')).length,2);
    assert.equal((await run(service,'0','mod 1 avicultura: gestion/granjas')).phase,'done');
    assert(fs.statSync(destination).size > 0);
    assert(!requests.some(url => url.includes('high.m3u8')));
    assert(logged('success', /descargado correctamente/), 'registra el exito');
    assert(logged('info', /Descarga iniciada/), 'registra la calidad elegida');

    // El dialogo propone el nombre del video saneado, no un generico.
    assert.equal(proposals[0], 'mod 1 avicultura gestion granjas.mp4', 'propone el nombre del video');
    // La carpeta elegida se recuerda para la siguiente descarga.
    assert.equal(preferences.get('ui.download.lastDirectory'), root, 'recuerda la carpeta');

    // La cola recibe el avance por su canal, con el nombre para etiquetar la fila.
    const sent = broadcasts.filter((entry) => entry.channel === 'ff:downloadChanged');
    assert(sent.length > 1, 'emite varios avisos de avance');
    assert(Array.isArray(sent[0].payload), 'el canal lleva la lista completa de la cola');
    assert.equal(sent[0].payload[0].label, 'mod 1 avicultura: gestion/granjas', 'la fila lleva el nombre del video');
    assert.equal(sent[0].payload[0].phase, 'queued', 'la fila nace en cola');
    assert.equal(sent[sent.length - 1].payload[0].phase, 'done');
    assert(sent.some((entry) => entry.payload.some((job) => job.phase === 'assembling')), 'avisa del ensamblado');

    // Regresion: un master con referencias absolutas a un almacenamiento externo
    // debe descargarse, y ese almacenamiento jamas recibe el token de la sesion.
    requests.length = 0;
    layout = 'absolute';
    destination = path.join(root,'externo.mp4');
    assert.equal((await service.qualities('asset')).length,2);
    assert.equal((await run(service,'0','Video externo')).phase,'done');
    assert(fs.statSync(destination).size > 0);
    assert(requests.some(url => url.startsWith('https://cdn.example/processed/')), 'usa el almacenamiento externo');
    assert(!requests.some(url => url.includes('cdn.example') && url.includes('token=secreto')), 'no filtra el token');
    // La segunda descarga ya parte de la carpeta recordada.
    assert.equal(proposals[1], path.join(root, 'Video externo.mp4'), 'reutiliza la carpeta anterior');
    layout = 'relative';

    await assert.rejects(service.start('asset','0','Video externo'), /nombre nuevo/);
    destination = path.join(root,'failed.mp4'); mode = 'reject';
    assert.equal((await run(service,'0','Video con fallo')).phase,'error');
    assert(!fs.existsSync(destination));
    assert(logged('error', /HTTP 403/), 'registra el codigo HTTP del fallo');
    assert(logged('error', /video\.example\/stream\/hls/), 'registra la ruta implicada');
    assert(!logs.some((entry) => JSON.stringify(entry).includes('secreto')), 'el registro no expone el token');

    destination = path.join(root,'redirigido.mp4'); mode = 'redirect';
    assert.equal((await run(service,'0','Video redirigido')).phase,'error');
    assert(logged('error', /redirig/), 'registra la redireccion rechazada');

    // Hasta tres descargas avanzan a la vez; la cuarta espera turno.
    mode = 'slow';
    const batch = [];
    for (let i = 1; i <= 4; i++) {
      destination = path.join(root,`cola-${i}.mp4`);
      batch.push(await service.start('asset','0',`Cola ${i}`));
    }
    const phaseOf = (id) => service.snapshot().find((job) => job.id === id).phase;
    assert.deepEqual(batch.slice(0, 3).map((job) => phaseOf(job.id)), ['downloading','downloading','downloading'],
      'las tres primeras arrancan sin esperarse');
    assert.equal(phaseOf(batch[3].id), 'queued', 'la cuarta espera a que se libere un turno');
    const live = service.snapshot().filter((job) => ['downloading','assembling','checking'].includes(job.phase));
    assert.equal(live.length, 3, 'nunca avanzan mas de tres');
    // Cancelar una de las que avanzan no frena a las otras.
    assert.equal(service.cancel(batch[1].id), true);
    assert.equal((await wait(service, batch[1].id)).phase,'cancelled');
    for (const index of [0, 2, 3]) {
      assert.equal((await wait(service, batch[index].id)).phase,'done');
      assert(fs.statSync(path.join(root,`cola-${index + 1}.mp4`)).size > 0);
    }
    assert(!fs.existsSync(path.join(root,'cola-2.mp4')), 'la cancelada no deja archivo');
    mode = 'ok';

    // Un destino que ya reservó otra fila se rechaza antes de encolar.
    destination = path.join(root,'duplicado.mp4');
    const reserved = await service.start('asset','0','Reservado');
    await assert.rejects(service.start('asset','0','Reservado otra vez'), /ya guardar|mismo archivo|otro nombre/i);
    await wait(service, reserved.id);

    // Cancelar una fila no detiene a la siguiente.
    mode = 'slow';
    destination = path.join(root,'cancelado-1.mp4');
    const doomed = await service.start('asset','0','Video cancelado');
    destination = path.join(root,'sobrevive.mp4');
    const survivor = await service.start('asset','0','Video que sigue');
    assert.equal(service.cancel(doomed.id), true);
    assert.equal((await wait(service, doomed.id)).phase,'cancelled');
    assert(!fs.existsSync(path.join(root,'cancelado-1.mp4')));
    assert.equal((await wait(service, survivor.id)).phase,'done');
    assert(fs.statSync(path.join(root,'sobrevive.mp4')).size > 0);
    assert(logged('warning', /cancelada por el usuario/), 'registra la cancelacion');

    // Las filas terminadas siguen a la vista para que el usuario vea el resultado.
    assert(service.snapshot().some((job) => job.phase === 'done'), 'conserva el historial reciente');
    await service.shutdown();
    assert(!fs.readdirSync(root).some(name => name.startsWith('.freeframe-download-')));
    console.log('download-service: PASS');
  } finally { Module._load = originalLoad; global.fetch = originalFetch; fs.rmSync(root,{recursive:true,force:true}); }
})().catch(error => { console.error(error); process.exitCode=1; });
