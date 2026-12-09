'use strict';

const { ipcMain } = require('electron');
const preferencesRepo = require('../../core/db/preferences.repo');
import type { IpcMainInvokeEvent } from 'electron';

/**
 * Preferencias locales de la interfaz.
 *
 * Son ajustes de comodidad (pestana inicial, orden de la biblioteca, etc.).
 * Nada aca es critico, por eso ningun fallo se propaga al renderer: se
 * devuelve el respaldo y la UI sigue funcionando con los valores por defecto.
 */

/** Envuelve un handler para que un error de base nunca tumbe el renderer. */
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function guard<T>(operation: () => T, fallback: T | null) {
  try {
    return { ok: true, data: operation() };
  } catch (error) {
    console.error('[prefs]', message(error));
    return { ok: false, error: message(error), data: fallback };
  }
}

function register(): void {
  /**
   * Lee una preferencia. `fallback` es opcional; si falta se usa el default
   * declarado en el repositorio.
   */
  ipcMain.handle('prefs:get', (_event: IpcMainInvokeEvent, payload: { key?: string; fallback?: unknown } = {}) => {
    const { key, fallback } = payload || {};
    // El respaldo se calcula fuera del guard para poder devolverlo tambien
    // cuando la propia lectura falla.
    const safeFallback = fallback === undefined ? null : fallback;
    return guard(() => preferencesRepo.get(key, fallback), safeFallback);
  });

  /** Guarda una preferencia y devuelve el valor almacenado. */
  ipcMain.handle('prefs:set', (_event: IpcMainInvokeEvent, payload: { key?: string; value?: unknown } = {}) => {
    const { key, value } = payload || {};
    return guard(() => preferencesRepo.set(key, value), null);
  });
}

module.exports = { register };
