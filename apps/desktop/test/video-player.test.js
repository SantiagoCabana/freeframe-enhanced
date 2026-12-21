'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

async function importCompiledModule() {
  const source = path.join(__dirname, '../dist/renderer/core/video-player.js');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freeframe-player-'));
  const target = path.join(tempDir, 'video-player.mjs');
  fs.copyFileSync(source, target);
  return { module: await import(`${pathToFileURL(target).href}?${Date.now()}`), tempDir };
}

function fakeVideo(nativeHls = false) {
  const listeners = new Map();
  return {
    src: '', paused: false, removed: false, loaded: false, error: null, listeners,
    canPlayType: () => nativeHls ? 'maybe' : '',
    addEventListener(name, listener) { listeners.set(name, listener); },
    removeEventListener(name, listener) {
      if (listeners.get(name) === listener) listeners.delete(name);
    },
    dispatch(name) { listeners.get(name)?.(); },
    pause() { this.paused = true; },
    removeAttribute(name) { if (name === 'src') { this.src = ''; this.removed = true; } },
    load() { this.loaded = true; }
  };
}

async function run() {
  const { module, tempDir } = await importCompiledModule();
  try {
    const nativeVideo = fakeVideo(true);
    const nativeCleanup = await module.attachVideoPlayer(nativeVideo, 'https://example/hls.m3u8');
    assert.strictEqual(nativeVideo.src, 'https://example/hls.m3u8', 'usa HLS nativo cuando está disponible');
    nativeCleanup();
    assert(nativeVideo.paused && nativeVideo.removed && nativeVideo.loaded,
      'la limpieza nativa detiene y libera el recurso');

    const calls = [];
    let destroyed = false;
    let hlsError;
    class FakeHls {
      static isSupported() { return true; }
      static Events = { ERROR: 'hlsError' };
      static ErrorTypes = { NETWORK_ERROR: 'networkError', MEDIA_ERROR: 'mediaError' };
      constructor(options) { calls.push(['construct', options]); }
      on(event, listener) { if (event === 'hlsError') hlsError = listener; }
      loadSource(url) { calls.push(['source', url]); }
      attachMedia(video) { calls.push(['media', video]); }
      startLoad() { calls.push(['startLoad']); }
      recoverMediaError() { calls.push(['recoverMediaError']); }
      destroy() { destroyed = true; }
    }
    const hlsVideo = fakeVideo(false);
    const failures = [];
    let ready = 0;
    const cleanup = await module.attachVideoPlayer(
      hlsVideo,
      'https://example/proxy.m3u8',
      async () => ({ default: FakeHls }),
      { onReady: () => { ready += 1; }, onError: (failure) => failures.push(failure) }
    );
    // Sin worker a proposito: la transferencia de buffers entre hilos agrega
    // codigo nativo justo donde se investigan fallos de acceso a memoria, y
    // aqui solo se reproduce un video a la vez.
    assert.deepStrictEqual(calls[0], ['construct', { enableWorker: false, lowLatencyMode: false }]);
    assert.deepStrictEqual(calls[1], ['source', 'https://example/proxy.m3u8']);
    assert.strictEqual(calls[2][0], 'media');
    assert.strictEqual(calls[2][1], hlsVideo);
    hlsVideo.dispatch('canplay');
    assert.strictEqual(ready, 1, 'informa cuando el video está listo');
    hlsError('hlsError', { fatal: true, type: 'networkError', details: 'manifestLoadError' });
    assert.deepStrictEqual(calls[3], ['startLoad'], 'reintenta una vez los errores de red');
    hlsError('hlsError', { fatal: true, type: 'networkError', details: 'manifestLoadError' });
    assert.strictEqual(failures[0].kind, 'network', 'expone el error fatal tras agotar el reintento');
    assert.match(failures[0].message, /descargar el video/);
    cleanup();
    assert.strictEqual(destroyed, true, 'destruye hls.js al salir del detalle');
    assert.strictEqual(hlsVideo.listeners.size, 0, 'retira listeners del elemento al salir');

    const mediaCalls = [];
    let mediaError;
    class MediaErrorHls extends FakeHls {
      on(_event, listener) { mediaError = listener; }
      recoverMediaError() { mediaCalls.push('recover'); }
    }
    const mediaFailures = [];
    const mediaCleanup = await module.attachVideoPlayer(fakeVideo(false), 'https://example/media.m3u8',
      async () => ({ default: MediaErrorHls }), { onError: (failure) => mediaFailures.push(failure) });
    mediaError('hlsError', { fatal: true, type: 'mediaError', details: 'bufferAppendError' });
    mediaError('hlsError', { fatal: true, type: 'mediaError', details: 'bufferAppendError' });
    assert.deepStrictEqual(mediaCalls, ['recover'], 'recupera una vez un error de medios');
    assert.strictEqual(mediaFailures[0].kind, 'media');
    mediaCleanup();

    await assert.rejects(module.attachVideoPlayer(fakeVideo(false), 'https://example/proxy.m3u8', async () => ({
      default: class UnsupportedHls { static isSupported() { return false; } }
    })), /no admite reproducción HLS/);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
  console.log('video-player: PASS');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
