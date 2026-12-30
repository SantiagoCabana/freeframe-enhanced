'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');
const { ignoreBrokenPipe } = require('../dist/main/core/stdio-guard');

// Una tuberia de salida cerrada (EPIPE) no debe tumbar el proceso principal.
const stream = new EventEmitter();
ignoreBrokenPipe(stream);
assert.doesNotThrow(() => stream.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })));
assert.doesNotThrow(() => stream.emit('error', Object.assign(new Error('destroyed'), { code: 'ERR_STREAM_DESTROYED' })));

// Cualquier otro error sigue a la vista.
assert.throws(() => stream.emit('error', Object.assign(new Error('disk full'), { code: 'ENOSPC' })), /disk full/);

assert.doesNotThrow(() => ignoreBrokenPipe(null), 'sin salida estandar no falla');

console.log('stdio-guard: PASS');
