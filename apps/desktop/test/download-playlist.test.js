'use strict';
const assert = require('node:assert/strict');
const { variants, mediaPlaylist, masterUrl, childUrl, secureUrl, describeUrl } = require('../dist/main/features/freeframe/download-playlist');
const media = '#EXTM3U\n#EXTINF:6,\na.ts\n#EXTINF:2.5,\nb.ts\n#EXT-X-ENDLIST\n';
assert.equal(mediaPlaylist(media).duration, 8.5);
assert.equal(mediaPlaylist(media).segments.length, 2);
assert.equal(variants(media).length, 1);
const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=360x640\n360p/index.m3u8\n';
assert.equal(variants(master)[0].label, '360p (360 × 640)');
assert.equal(variants(master)[0].uri, '360p/index.m3u8');
assert.throws(() => variants(master.replace('BANDWIDTH=', 'AUDIO="audio",BANDWIDTH=')), /pistas separadas/);
assert.throws(() => mediaPlaylist(media.replace('#EXT-X-ENDLIST', '')), /directo/);
for (const tag of ['#EXT-X-KEY:METHOD=AES-128', '#EXT-X-MAP:URI="init.mp4"', '#EXT-X-BYTERANGE:123', '#EXT-X-GAP', '#EXT-X-DISCONTINUITY']) {
  assert.throws(() => mediaPlaylist(media.replace('#EXTINF:6,', `${tag}\n#EXTINF:6,`)), /formato HLS/);
}
assert.throws(() => mediaPlaylist(media.replace('a.ts', '')), /Falta/);
const base = 'https://video.example/stream/hls/asset/master.m3u8?token=example';
// El master si va contra lista blanca: debe pertenecer al proxy de la API.
assert.equal(masterUrl('/stream/hls/asset/master.m3u8?token=example', 'https://video.example'), base);
assert.equal(masterUrl('/stream/hls/a/master.m3u8', 'https://video.example/'), 'https://video.example/stream/hls/a/master.m3u8');
for (const uri of ['https://other.example/stream/hls/a', '/admin', 'http://video.example/stream/hls/a']) {
  assert.throws(() => masterUrl(uri, 'https://video.example'), /proxy seguro|conexión segura/);
}
// Las referencias internas se resuelven contra el master, como hace el reproductor.
assert.equal(childUrl('360p/index.m3u8', base), 'https://video.example/stream/hls/asset/360p/index.m3u8?token=example');
assert.equal(childUrl('/otra/ruta/index.m3u8', base), 'https://video.example/otra/ruta/index.m3u8?token=example');
// Un almacenamiento externo se acepta, pero jamas recibe nuestro token.
const external = childUrl('https://cdn.example/processed/p/a/v/360p/seg0.ts?X-Amz-Signature=abc', base);
assert.equal(external, 'https://cdn.example/processed/p/a/v/360p/seg0.ts?X-Amz-Signature=abc');
assert.ok(!external.includes('token=example'));
for (const uri of ['file:///tmp/a', 'http://video.example/a.ts', 'https://user:pass@video.example/a.ts']) {
  assert.throws(() => childUrl(uri, base), /conexión segura|interpretar/);
}
assert.throws(() => childUrl('', base), /dónde está el contenido/);
assert.equal(secureUrl(base), base);
assert.throws(() => secureUrl('http://video.example/a.ts'), /conexión segura/);
// El log nunca debe incluir el token ni la firma.
assert.equal(describeUrl(base), 'https://video.example/stream/hls/asset/master.m3u8');
assert.equal(describeUrl('no-es-url'), '[dirección ilegible]');
console.log('download-playlist: PASS');
