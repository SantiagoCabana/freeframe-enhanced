'use strict';

/**
 * Copia a `dist/` todo lo que TypeScript no compila: HTML, CSS, imágenes y
 * avisos de licencia.
 *
 * El diseño es deliberado: `dist/` es un espejo exacto de `src/`, con la misma
 * profundidad de carpetas. Así `main.js` sigue resolviendo `../preload/preload.js`,
 * `../renderer/index.html` y `../../assets/icon.png`, y `ffmpeg/paths.js` sigue
 * subiendo cuatro niveles hasta `bin/`. Cambiar la forma del árbol obligaría a
 * reescribir esas rutas y a mantener dos layouts distintos en la cabeza.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');

// Todo lo que no sea código viaja tal cual. Los `.js` quedan fuera a
// propósito: mientras dure la migración es el propio compilador quien los
// emite a `dist/`, y copiarlos aquí sobrescribiría su salida.
const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs']);

function shouldCopy(fileName) {
  const ext = path.extname(fileName).toLowerCase();
  if (fileName.endsWith('.d.ts')) return false;
  return !CODE_EXTENSIONS.has(ext);
}

function copyTree(from, to) {
  const entries = fs.readdirSync(from, { withFileTypes: true });
  let copied = 0;

  for (const entry of entries) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);

    if (entry.isDirectory()) {
      copied += copyTree(source, target);
      continue;
    }

    if (!entry.isFile() || !shouldCopy(entry.name)) continue;

    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
    copied += 1;
  }

  return copied;
}

function main() {
  if (!fs.existsSync(DIST)) {
    console.error('[assets] falta dist/: compila TypeScript antes de copiar recursos');
    process.exit(1);
  }

  let copied = copyTree(SRC, DIST);
  const hlsSource = path.join(ROOT, 'node_modules', 'hls.js', 'dist', 'hls.mjs');
  const hlsTarget = path.join(DIST, 'renderer', 'vendor', 'hls.mjs');
  const hlsLicenseSource = path.join(ROOT, 'node_modules', 'hls.js', 'LICENSE');
  const hlsLicenseTarget = path.join(DIST, 'renderer', 'vendor', 'hls.LICENSE.txt');
  fs.mkdirSync(path.dirname(hlsTarget), { recursive: true });
  fs.copyFileSync(hlsSource, hlsTarget);
  fs.copyFileSync(hlsLicenseSource, hlsLicenseTarget);
  copied += 2;
  console.log(`[assets] ${copied} recurso(s) copiado(s) a dist/`);
}

main();
