'use strict';

const path = require('path');
const fs = require('fs');

const IS_WINDOWS = process.platform === 'win32';
const FFMPEG_BIN = IS_WINDOWS ? 'ffmpeg.exe' : 'ffmpeg';

let cachedPath: string | null = null;

/**
 * Resuelve la ruta al binario de FFmpeg.
 *
 * Empaquetado: extraResources deja el binario en <resources>/bin/
 * Desarrollo:  electron-app/bin/  (desde src/main/core/ffmpeg -> ../../../../bin)
 *
 * El resultado se cachea: en Windows fs.existsSync sobre rutas de red
 * o con antivirus activo es costoso, y esto se llama por cada conversion.
 */
function getFfmpegPath(): string {
  if (cachedPath) return cachedPath;

  const candidates = [
    path.join(process.resourcesPath || '', 'bin', FFMPEG_BIN),
    path.join(__dirname, '..', '..', '..', '..', 'bin', FFMPEG_BIN)
  ];

  let resolved = candidates.find((candidate) => candidate && fs.existsSync(candidate));

  // Si no se encuentra, devolvemos el candidato de desarrollo para que el
  // mensaje de error muestre una ruta concreta en vez de undefined.
  if (!resolved) return candidates[1];

  // En Linux/macOS el binario puede perder el bit de ejecucion al copiarse.
  if (!IS_WINDOWS) {
    try {
      fs.chmodSync(resolved, 0o755);
    } catch {
      // Sin permisos para chmod: si ya era ejecutable igual funciona.
    }
  }

  cachedPath = resolved;
  return resolved;
}

function ffmpegExists(): boolean {
  return fs.existsSync(getFfmpegPath());
}

module.exports = { getFfmpegPath, ffmpegExists, IS_WINDOWS };
