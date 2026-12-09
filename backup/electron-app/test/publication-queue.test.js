'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

async function main() {
  const libDir = path.join(__dirname, '..', 'dist', 'renderer', 'core');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'freeframe-publication-queue-'));
  // La cola importa el guardian de la interfaz, que a su vez usa dom.js: hay que
  // llevar la cadena completa. El package.json marca la carpeta como ESM para
  // que los .js se carguen como modulos sin renombrarlos.
  fs.writeFileSync(path.join(temporary, 'package.json'), '{"type":"module"}');
  for (const name of ['publication-queue.js', 'ui-guard.js', 'dom.js']) {
    fs.copyFileSync(path.join(libDir, name), path.join(temporary, name));
  }
  const modulePath = path.join(temporary, 'publication-queue.js');
  global.CustomEvent = class CustomEvent { constructor(type, options) { this.type = type; this.detail = options.detail; } };
  global.document = { dispatchEvent() {} };

  let stored = [];
  let listener = () => {};
  const emit = () => listener(stored.map((job) => ({ ...job, options: { ...job.options } })));
  global.window = { api: { publications: {
    onJobs(callback) { listener = callback; return () => {}; },
    async jobs() { return stored; },
    async enqueue(items) {
      stored.push(...items.map((item) => ({
        ...item, filePath: item.filePath || null, videoId: item.videoId || null,
        phase: 'queued', percent: null, etaSec: null, error: null, upload: null,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
      })));
      emit();
      return stored;
    },
    async cancel(id) {
      const job = stored.find((item) => item.id === id);
      if (!job) return { cancelled: false };
      job.phase = 'cancelled'; emit(); return { cancelled: true };
    },
    async cancelAll() {
      let cancelled = 0;
      stored.forEach((job) => { if (!['done', 'error', 'cancelled'].includes(job.phase)) { job.phase = 'cancelled'; cancelled += 1; } });
      emit(); return { cancelled };
    },
    async resumeAll() {
      let resumed = 0;
      stored.forEach((job) => {
        if (job.phase === 'paused' && job.pausedFrom === 'queued') {
          job.phase = 'queued';
          job.pausedFrom = undefined;
          resumed += 1;
        }
      });
      emit(); return { resumed };
    },
    async pause(id, paused) {
      const job = stored.find((item) => item.id === id);
      if (!job) return { paused: false };
      job.phase = paused ? 'paused' : 'queued';
      job.pausedFrom = paused ? 'queued' : undefined;
      emit(); return { paused };
    },
    async clear() { const before = stored.length; stored = stored.filter((job) => !['done', 'error', 'cancelled'].includes(job.phase)); emit(); return { cleared: before - stored.length }; }
  } } };

  try {
    const queue = await import(pathToFileURL(modulePath).href);
    const tickets = queue.enqueueFiles(['/tmp/uno.mp4', '/tmp/dos.mov', '/tmp/tres.mkv', '/tmp/cuatro.avi'], {
      projectId: 'project-1', folderId: 'folder-1'
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.strictEqual(queue.publicationJobs().length, 4, 'los cuatro trabajos quedan representados por el coordinador');
    assert.strictEqual(queue.publicationJobs()[1].options.folderId, 'folder-1');

    assert.strictEqual(await queue.pausePublication(tickets[1].job.id), true);
    assert.strictEqual(queue.publicationJobs()[1].phase, 'paused');
    assert.strictEqual(await queue.resumePublication(tickets[1].job.id), true);
    assert.strictEqual(queue.publicationJobs()[1].phase, 'queued');

    await queue.pausePublication(tickets[2].job.id);
    assert.strictEqual(await queue.resumeAllPublications(), 1, 'reanuda en bloque solo los trabajos pendientes pausados');
    assert.strictEqual(queue.publicationJobs()[2].phase, 'queued');

    stored[0].phase = 'done';
    stored[0].percent = 100;
    stored[0].videoId = 91;
    stored[0].upload = { videoId: 91, assetId: 'asset-91', versionId: 'v1', status: 'ready', s3Prefix: 'p', totalFiles: 1, totalBytes: 1 };
    emit();
    const first = await tickets[0].done;
    assert.strictEqual(first.job.phase, 'done');
    assert.strictEqual(first.upload.assetId, 'asset-91');

    assert.strictEqual(await queue.cancelAllPublications(), 3, 'cancela todos los trabajos restantes en una sola operación principal');
    const rest = await Promise.all(tickets.slice(1).map((ticket) => ticket.done));
    assert(rest.every((result) => result.job.phase === 'cancelled'));
    console.log('publication-queue: PASS');
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
