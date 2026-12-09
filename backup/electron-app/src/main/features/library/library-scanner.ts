'use strict';

const fs = require('fs');
const path = require('path');
const { getRootOutputDir, getDirSize, slugify } = require('../../core/fs/storage');
const videosRepo = require('../../core/db/videos.repo');

interface ScannedRendition {
  name: string;
  width: number;
  height: number;
  playlistPath: string;
  sizeBytes: number;
}

interface InspectedFolder {
  title: string;
  slug: string;
  sourcePath: string;
  outputDir: string;
  masterPlaylist: string;
  durationSec: number;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  renditions: ScannedRendition[];
}

interface ScanResult {
  scanned: number;
  imported: number;
  repaired: number;
  existing: number;
  invalid: number;
  conflicts: number;
}

function readText(filePath: string): string {
  return fs.readFileSync(filePath, 'utf8');
}

function relativeFiles(manifest: string): string[] {
  return manifest.split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

function safeChild(root: string, relative: string): string | null {
  if (!relative || path.isAbsolute(relative) || relative.includes('\\')) return null;
  const resolved = path.resolve(root, relative);
  return resolved.startsWith(path.resolve(root) + path.sep) ? resolved : null;
}

function inspectFolder(outputDir: string): InspectedFolder | null {
  const masterPlaylist = path.join(outputDir, 'master.m3u8');
  if (!fs.existsSync(masterPlaylist)) return null;

  const master = readText(masterPlaylist);
  const lines = master.split(/\r?\n/);
  const renditions: Array<ScannedRendition & { durationSec: number }> = [];

  for (let index = 0; index < lines.length; index += 1) {
    const streamInfo = lines[index]!;
    if (!streamInfo.startsWith('#EXT-X-STREAM-INF:')) continue;
    const relative = String(lines[index + 1] || '').trim();
    const playlistPath = safeChild(outputDir, relative);
    if (!playlistPath || !fs.existsSync(playlistPath)) return null;

    const playlist = readText(playlistPath);
    if (!playlist.includes('#EXT-X-ENDLIST')) return null;
    const segments = relativeFiles(playlist).filter((item) => item.toLowerCase().endsWith('.ts'));
    if (!segments.length) return null;
    const playlistDir = path.dirname(playlistPath);
    if (segments.some((segment) => {
      const full = safeChild(playlistDir, segment);
      return !full || !fs.existsSync(full) || fs.statSync(full).size === 0;
    })) return null;

    const resolution = streamInfo.match(/RESOLUTION=(\d+)x(\d+)/i);
    renditions.push({
      name: path.basename(path.dirname(relative)) || `${renditions.length + 1}p`,
      width: resolution ? Number(resolution[1]!) : 0,
      height: resolution ? Number(resolution[2]!) : 0,
      playlistPath,
      sizeBytes: getDirSize(playlistDir),
      durationSec: Array.from(playlist.matchAll(/#EXTINF:([\d.]+)/g))
        .reduce((sum, match) => sum + Number(match[1] || 0), 0)
    });
  }

  if (!renditions.length) return null;
  renditions.sort((a, b) => b.height - a.height);
  return {
    title: path.basename(outputDir),
    slug: slugify(path.basename(outputDir)),
    sourcePath: masterPlaylist,
    outputDir,
    masterPlaylist,
    durationSec: Math.max(...renditions.map((item) => item.durationSec)),
    width: renditions[0]!.width || null,
    height: renditions[0]!.height || null,
    sizeBytes: getDirSize(outputDir),
    renditions: renditions.map(({ durationSec, ...item }) => item)
  };
}

function scanAndRecover(): ScanResult {
  const root = getRootOutputDir();
  const result = { scanned: 0, imported: 0, repaired: 0, existing: 0, invalid: 0, conflicts: 0 };
  if (!fs.existsSync(root)) return result;

  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    result.scanned += 1;
    try {
      const data = inspectFolder(path.join(root, entry.name));
      if (!data) {
        result.invalid += 1;
        continue;
      }
      const recovered = videosRepo.recoverVideo(data);
      if (recovered.action === 'imported') result.imported += 1;
      else if (recovered.action === 'repaired') result.repaired += 1;
      else if (recovered.action === 'conflict') result.conflicts += 1;
      else result.existing += 1;
    } catch {
      result.invalid += 1;
    }
  }
  return result;
}

module.exports = { inspectFolder, scanAndRecover, safeChild };
