'use strict';

const { shell } = require('electron');
const fs = require('fs');
const path = require('path');

/**
 * Apertura de carpetas en el explorador de archivos del sistema.
 *
 * Usamos SIEMPRE `shell.showItemInFolder` y nunca `shell.openPath` sobre un
 * directorio. La diferencia importa en Linux:
 *
 *   - `openPath(dir)` delega en xdg-open, que resuelve por asociacion MIME de
 *     `inode/directory`. Si el usuario tiene un editor de codigo registrado para
 *     ese tipo, la carpeta se abre en el editor en vez del explorador.
 *   - `showItemInFolder(archivo)` habla por D-Bus con org.freedesktop.FileManager1,
 *     que siempre es el gestor de archivos real (Nautilus, Dolphin, Thunar).
 *
 * En Windows ambas terminan en el Explorador, asi que unificar no cambia nada ahi
 * y de paso deja el archivo seleccionado al abrir.
 */

/** Archivos que preferimos seleccionar al abrir una carpeta de salida. */
const PREFERRED_ITEMS = ['master.m3u8'];

/**
 * Devuelve la ruta que conviene pasarle al explorador para mostrar `dirPath`.
 * Preferimos un archivo conocido dentro de la carpeta: asi el gestor abre la
 * carpeta en si con ese archivo resaltado. Si no hay ninguno, caemos al primer
 * archivo disponible y, en ultima instancia, a la carpeta misma (lo que abre la
 * carpeta padre con esta seleccionada).
 *
 * @param {string} dirPath
 * @returns {string}
 */
interface RevealResult {
  revealed: boolean;
  reason?: 'empty' | 'missing';
  shown?: string;
}

function pickItemToReveal(dirPath: string): string {
  for (const name of PREFERRED_ITEMS) {
    const candidate = path.join(dirPath, name);
    if (fs.existsSync(candidate)) return candidate;
  }

  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    const firstFile = entries.find((entry: import('fs').Dirent) => entry.isFile());
    if (firstFile) return path.join(dirPath, firstFile.name);
  } catch {
    // Carpeta ilegible: seguimos con la carpeta misma.
  }

  return dirPath;
}

/**
 * Abre `targetPath` en el explorador de archivos del sistema.
 *
 * @param {string} targetPath Archivo o carpeta.
 * @returns {{ revealed: boolean, reason?: string, shown?: string }}
 */
function revealPath(targetPath: string): RevealResult {
  if (!targetPath) return { revealed: false, reason: 'empty' };

  let stats;
  try {
    stats = fs.statSync(targetPath);
  } catch {
    return { revealed: false, reason: 'missing' };
  }

  const itemToShow = stats.isDirectory() ? pickItemToReveal(targetPath) : targetPath;

  shell.showItemInFolder(itemToShow);
  return { revealed: true, shown: itemToShow };
}

module.exports = { revealPath, pickItemToReveal, PREFERRED_ITEMS };
