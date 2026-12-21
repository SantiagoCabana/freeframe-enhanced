'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomUUID } = require('crypto');
const api = require('./api');
const session = require('./session');
const { runFfmpeg } = require('../../core/ffmpeg/runner');

const MAX_BYTES = 10 * 1024 * 1024;
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

interface ThumbnailSource { filePath?: string; streamUrl?: string; timeSeconds?: number }

function validatedStreamUrl(value: string): string {
  const current = session.get();
  if (!current?.baseUrl) throw new Error('No hay una sesión activa de FreeFrame.');
  let stream: URL;
  let base: URL;
  try {
    stream = new URL(value);
    base = new URL(current.baseUrl);
  } catch {
    throw new Error('La dirección del video no es válida.');
  }
  if (stream.protocol !== 'https:' || stream.origin !== base.origin
    || !stream.pathname.startsWith('/stream/hls/') || !stream.searchParams.has('token')) {
    throw new Error('La dirección del video no pertenece al proxy seguro de FreeFrame.');
  }
  return stream.toString();
}

async function normalizeSource(source: ThumbnailSource, outputPath: string): Promise<void> {
  if (Boolean(source.filePath) === Boolean(source.streamUrl)) {
    throw new Error('Selecciona una imagen o un fotograma del video.');
  }
  if (source.filePath) {
    const extension = path.extname(source.filePath).toLowerCase();
    if (!IMAGE_EXTENSIONS.has(extension)) throw new Error('La imagen debe ser JPG, PNG o WEBP.');
    const stat = await fs.promises.stat(source.filePath);
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('La imagen supera el límite de 10 MB.');
    const converted = await runFfmpeg([
      '-hide_banner', '-loglevel', 'error', '-y', '-i', source.filePath,
      '-frames:v', '1', '-vf', 'scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720',
      '-q:v', '2', outputPath
    ]);
    if (!converted.success) throw new Error(converted.error || converted.stderr || 'No se pudo preparar la imagen.');
    return;
  }
  if (!source.streamUrl) throw new Error('Falta el video para obtener el fotograma.');
  const streamUrl = validatedStreamUrl(source.streamUrl);
  const time = Number.isFinite(source.timeSeconds) ? Math.max(0, source.timeSeconds || 0) : 0;
  const extracted = await runFfmpeg([
    '-hide_banner', '-loglevel', 'error', '-y', '-ss', String(time), '-i', streamUrl,
    '-frames:v', '1', '-vf', 'scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720',
    '-q:v', '2', outputPath
  ]);
  if (!extracted.success) throw new Error(extracted.error || extracted.stderr || 'No se pudo extraer el fotograma.');
}

async function uploadThumbnail(assetId: string, source: ThumbnailSource) {
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'freeframe-thumb-'));
  const outputPath = path.join(tempDir, `${randomUUID()}.jpg`);
  try {
    await normalizeSource(source, outputPath);
    const image = await fs.promises.readFile(outputPath);
    if (image.length > MAX_BYTES) throw new Error('La miniatura preparada supera el límite de 10 MB.');
    const target = await api.presignThumbnail(assetId);
    if (image.length > target.maxBytes) throw new Error('La miniatura supera el límite permitido por FreeFrame.');
    const response = await fetch(target.url, {
      method: 'PUT',
      headers: { 'Content-Type': target.contentType, 'Cache-Control': target.cacheControl },
      body: image
    });
    if (!response.ok) throw new Error(`El almacenamiento rechazó la miniatura (HTTP ${response.status}).`);
    return api.completeThumbnail(assetId, target.versionId, target.thumbnailId,
      source.streamUrl ? 'frame' : 'upload');
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  }
}

module.exports = { uploadThumbnail, normalizeSource, validatedStreamUrl, MAX_BYTES, IMAGE_EXTENSIONS };
