'use strict';

const { app } = require('electron');
const path = require('path');
const fs = require('fs');

const OUTPUT_FOLDER_NAME = 'Conversor_M3U8_Output';

/**
 * Largo maximo del nombre de carpeta.
 *
 * Windows limita la ruta completa a 260 caracteres y adentro todavia
 * cuelgan subcarpetas de calidad y nombres de segmento
 * (\1080p\seg_000.ts ya son ~20). Un titulo largo sin recortar puede
 * hacer fallar la escritura recien a mitad de conversion.
 */
const MAX_SLUG_LENGTH = 60;

/**
 * Nombres reservados por Windows: no pueden existir como archivo ni
 * carpeta, con o sin extension.
 */
const WINDOWS_RESERVED = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9'
]);

/** Carpeta raiz donde se dejan todas las conversiones. */
function getRootOutputDir(): string {
  return path.join(app.getPath('videos'), OUTPUT_FOLDER_NAME);
}

/**
 * Convierte el nombre de un archivo en un identificador apto para URL
 * y para el sistema de archivos.
 *
 * La carpeta se sirve despues por HTTP, donde los acentos y espacios
 * obligan a escapar cada ruta. Ademas Windows prohibe \ / : * ? " < > |
 * en nombres de archivo, asi que normalizar evita fallas al escribir.
 *
 *   "Mi Vídeo Ñandú (final).mp4" -> "mi-video-nandu-final"
 */
function slugify(name: unknown): string {
  const base = String(name || '')
    // NFD separa la letra de su acento y el rango \u0300-\u036f los borra.
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[ñÑ]/g, 'n')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, '');

  if (!base) return 'video';
  if (WINDOWS_RESERVED.has(base)) return `${base}-video`;
  return base;
}

/**
 * Carpeta de salida para un video concreto.
 *
 * Con una huella de contenido, dos nombres iguales con bytes diferentes quedan
 * aislados y el mismo contenido conserva siempre la misma ruta.
 */
function getVideoOutputDir(inputFile: string, contentHash?: string): string {
  const baseName = path.basename(inputFile, path.extname(inputFile));
  const slug = slugify(baseName);
  const root = getRootOutputDir();

  const suffix = String(contentHash || '').replace(/[^a-f0-9]/gi, '').slice(0, 12).toLowerCase();
  return path.join(root, suffix ? `${slug}--${suffix}` : slug);
}

/**
 * Crea el directorio si no existe.
 * recursive:true tambien evita el error si otro proceso lo creo antes.
 */
function ensureDir(dirPath: string): string {
  fs.mkdirSync(dirPath, { recursive: true });
  return dirPath;
}

/**
 * Borra una carpeta de salida (conversion cancelada o fallida).
 *
 * Solo se permite borrar dentro de la carpeta raiz de conversiones:
 * es una operacion recursiva y una ruta inesperada no debe poder
 * destruir nada fuera de ese ambito.
 */
function removeDir(dirPath?: string | null): boolean {
  if (!dirPath) return false;

  const root = getRootOutputDir();
  const resolved = path.resolve(dirPath);

  if (resolved === path.resolve(root)) return false;
  if (!resolved.startsWith(path.resolve(root) + path.sep)) return false;

  try {
    fs.rmSync(resolved, { recursive: true, force: true });
    return true;
  } catch {
    // En Windows el antivirus puede tener un handle abierto sobre los .ts
    // recien escritos. No es critico: quedan archivos huerfanos, nada mas.
    return false;
  }
}

/** Suma el peso de todos los archivos de un arbol de directorios. */
function getDirSize(dirPath: string): number {
  let total = 0;

  try {
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        total += getDirSize(full);
      } else if (entry.isFile()) {
        total += fs.statSync(full).size;
      }
    }
  } catch {
    // Carpeta borrada mientras se recorria: se devuelve lo acumulado.
  }

  return total;
}

module.exports = {
  OUTPUT_FOLDER_NAME,
  MAX_SLUG_LENGTH,
  getRootOutputDir,
  getVideoOutputDir,
  slugify,
  ensureDir,
  removeDir,
  getDirSize
};
