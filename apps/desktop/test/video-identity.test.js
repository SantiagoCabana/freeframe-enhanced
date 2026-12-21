'use strict';

const assert = require('assert');
const { videoIdentity } = require('../dist/main/features/library/video-identity');

assert.strictEqual(videoIdentity('/videos/Clase Uno.MP4'), 'clase uno');
assert.strictEqual(videoIdentity('C:\\Videos\\CLASE UNO.mov'), 'clase uno');
assert.strictEqual(videoIdentity('/videos/ Árbol .mkv'), 'árbol');
assert.strictEqual(videoIdentity('/videos/archivo.final.mp4'), 'archivo.final');
assert.strictEqual(videoIdentity(''), '');

console.log('video-identity: PASS');
