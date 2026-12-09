'use strict';

const fs = require('fs');
const path = require('path');

const { runFfmpeg } = require('./runner');

const THUMBNAIL_NAME = 'thumbnail.jpg';

interface ThumbnailSuccess {
  success: true;
  path: string;
  sizeBytes: number;
  existing?: boolean;
}

interface ThumbnailFailure {
  success: false;
  path: string;
  error: string;
}

type ThumbnailResult = ThumbnailSuccess | ThumbnailFailure;

function thumbnailPath(outputDir: string): string {
  return path.join(outputDir, THUMBNAIL_NAME);
}

function firstPlayableInput(outputDir: string): string | null {
  const masterPath = path.join(outputDir, 'master.m3u8');
  if (!fs.existsSync(masterPath)) return null;

  try {
    const master = fs.readFileSync(masterPath, 'utf8');
    const relative = master.split(/\r?\n/)
      .map((line: string) => line.trim())
      .find((line: string) => line && !line.startsWith('#') && line.toLowerCase().endsWith('.m3u8'));
    if (!relative || path.isAbsolute(relative) || relative.includes('\\')) return null;
    const resolved = path.resolve(outputDir, relative);
    if (!resolved.startsWith(path.resolve(outputDir) + path.sep)) return null;
    return fs.existsSync(resolved) ? resolved : null;
  } catch {
    return null;
  }
}

async function generateThumbnail(inputFile: string, outputDir: string): Promise<ThumbnailResult> {
  const target = thumbnailPath(outputDir);
  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', inputFile,
    '-vf', 'thumbnail,format=yuvj420p',
    '-q:v', '2', '-frames:v', '1',
    target
  ];
  const result = await runFfmpeg(args);
  const exists = fs.existsSync(target) && fs.statSync(target).size > 0;
  if (!result.success || !exists) {
    try { fs.rmSync(target, { force: true }); } catch {}
    return { success: false, path: target, error: result.error || result.stderr || 'No se genero la portada.' };
  }
  return { success: true, path: target, sizeBytes: fs.statSync(target).size };
}

async function ensureThumbnail({ outputDir, sourcePath }: { outputDir: string; sourcePath?: string | null }): Promise<ThumbnailResult> {
  const target = thumbnailPath(outputDir);
  if (fs.existsSync(target) && fs.statSync(target).size > 0) {
    return { success: true, path: target, sizeBytes: fs.statSync(target).size, existing: true };
  }

  const inputs = [];
  if (sourcePath && fs.existsSync(sourcePath)) inputs.push(sourcePath);
  const fallback = firstPlayableInput(outputDir);
  if (fallback && !inputs.includes(fallback)) inputs.push(fallback);

  let last: ThumbnailResult = { success: false, path: target, error: 'No hay una fuente disponible para generar la portada.' };
  for (const inputFile of inputs) {
    last = await generateThumbnail(inputFile, outputDir);
    if (last.success) return last;
  }
  return last;
}

module.exports = {
  THUMBNAIL_NAME,
  thumbnailPath,
  firstPlayableInput,
  generateThumbnail,
  ensureThumbnail
};
