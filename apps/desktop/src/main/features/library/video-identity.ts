'use strict';

const path = require('path');

/** Nombre estable usado para impedir conversiones duplicadas. */
function videoIdentity(filePath: string): string {
  const filename = String(filePath || '').split(/[\\/]/).pop() || '';
  return path.basename(filename, path.extname(filename))
    .normalize('NFKC')
    .trim()
    .toLocaleLowerCase('es');
}

module.exports = { videoIdentity };
