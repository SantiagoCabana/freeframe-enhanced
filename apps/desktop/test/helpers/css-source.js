'use strict';

const fs = require('fs');
const path = require('path');

function readCssGraph(entryFile) {
  const visited = new Set();
  const files = [];

  function visit(file) {
    const absolute = path.resolve(file);
    if (visited.has(absolute)) throw new Error(`Importación CSS duplicada o circular: ${absolute}`);
    visited.add(absolute);
    files.push(absolute);
    const source = fs.readFileSync(absolute, 'utf8');
    const imports = [...source.matchAll(/@import\s+['"]([^'"]+)['"]\s*;/g)];
    const imported = imports.map((match) => visit(path.resolve(path.dirname(absolute), match[1]))).join('\n');
    return `${imported}\n${source.replace(/@import\s+['"][^'"]+['"]\s*;/g, '')}`;
  }

  return { css: visit(entryFile), files };
}

module.exports = { readCssGraph };
