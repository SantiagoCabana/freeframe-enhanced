'use strict';

const { getDb } = require('./index');
import type Database from 'better-sqlite3';
import type { UnknownRecord } from '../../../shared/contracts/index.js';

/**
 * Preferencias locales de la interfaz, guardadas en la tabla `settings`.
 *
 * La tabla ya existe desde la migracion v1 (key TEXT PRIMARY KEY, value TEXT,
 * updated_at TEXT), asi que este repositorio NO agrega ni modifica migraciones:
 * solo le da un uso tipado. El valor se guarda siempre como JSON, incluso los
 * escalares, para que `true`, `"true"` y `1` no se confundan al leerlos.
 *
 * Regla de oro: una preferencia rota jamas debe impedir que la app abra. Por
 * eso las lecturas nunca lanzan; ante una fila corrupta se devuelve el valor
 * por defecto y se deja rastro en consola.
 */

// Limites defensivos. Una clave es un identificador corto, no texto libre, y
// una preferencia de UI no tiene por que pesar mas que un par de kilobytes.
const MAX_KEY_LENGTH = 128;
const MAX_VALUE_BYTES = 64 * 1024;
const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

/**
 * Valores por defecto conocidos.
 *
 * Sirven cuando el renderer pide una preferencia sin indicar respaldo: asi el
 * valor inicial vive en un solo lugar y no repartido por cada vista.
 */
const DEFAULTS: Record<string, unknown> = {
  'ui.activeTab': 'remote',
  'ui.library.sortBy': 'created_at',
  'ui.library.sortDir': 'desc',
  'ui.library.pageSize': 200,
  'ui.library.density': 'comfortable',
  'ui.logs.expanded': false,
  'ui.theme': 'light',
  'ui.remote.lastProjectId': null,
  'ui.remote.lastFolderId': null,
  'ui.download.lastDirectory': null,
};

const cache = new Map<string, Database.Statement>();

function stmt(sql: string): Database.Statement {
  let prepared = cache.get(sql);
  if (!prepared) {
    const created = getDb().prepare(sql);
    cache.set(sql, created);
    prepared = created;
  }
  return prepared!;
}

/** Limpia el cache de sentencias (necesario si se reabre la base). */
function resetCache() {
  cache.clear();
}

/**
 * Valida la clave antes de tocar la base.
 *
 * Se rechaza aca y no en SQL porque una clave vacia o con espacios seria una
 * fila imposible de volver a encontrar desde el codigo.
 */
function assertKey(key: unknown): string {
  if (typeof key !== 'string') {
    throw new TypeError('La clave de preferencia debe ser texto.');
  }
  const trimmed = key.trim();
  if (!trimmed) {
    throw new Error('La clave de preferencia no puede estar vacia.');
  }
  if (trimmed.length > MAX_KEY_LENGTH) {
    throw new Error(`La clave de preferencia supera ${MAX_KEY_LENGTH} caracteres.`);
  }
  if (!KEY_PATTERN.test(trimmed)) {
    throw new Error(
      'La clave de preferencia solo admite letras, numeros y los signos . _ : -'
    );
  }
  return trimmed;
}

/** Copia profunda para que nadie mute el objeto compartido de DEFAULTS. */
function clone<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  try {
    return structuredClone(value);
  } catch {
    // structuredClone falla con funciones o proxies; el JSON es suficiente
    // para lo que se guarda aca.
    return JSON.parse(JSON.stringify(value));
  }
}

/** Valor por defecto declarado para una clave, o `null` si no hay ninguno. */
function getDefault(key: string): unknown {
  return Object.prototype.hasOwnProperty.call(DEFAULTS, key)
    ? clone(DEFAULTS[key])
    : null;
}

/**
 * Serializa a JSON validando lo que no se puede guardar.
 *
 * `undefined` se normaliza a `null`: JSON.stringify(undefined) devuelve
 * `undefined` (no una cadena) y terminaria escribiendo NULL sin aviso.
 */
function serialize(value: unknown): string {
  const normalized = value === undefined ? null : value;

  let json;
  try {
    json = JSON.stringify(normalized);
  } catch (error) {
    throw new Error(`El valor no se puede serializar a JSON: ${errorMessage(error)}`);
  }

  if (json === undefined) {
    throw new Error('El valor no se puede serializar a JSON (funcion o simbolo).');
  }
  if (Buffer.byteLength(json, 'utf8') > MAX_VALUE_BYTES) {
    throw new Error(`La preferencia supera el limite de ${MAX_VALUE_BYTES} bytes.`);
  }

  return json;
}

function isPlainObject(value: unknown): value is UnknownRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Lee una preferencia ya decodificada.
 *
 * Orden de resolucion: el valor guardado, luego el respaldo que pasa quien
 * llama y por ultimo el default declarado. El respaldo explicito gana sobre
 * DEFAULTS porque es la intencion mas cercana al punto de uso.
 *
 * @param {string} key
 * @param {*} [fallback]
 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? 'Error desconocido');
}

function get<T = unknown>(key: string, fallback?: T): T | unknown {
  const safeKey = assertKey(key);
  const resolveFallback = () =>
    fallback === undefined ? getDefault(safeKey) : clone(fallback);

  let row;
  try {
    row = stmt('SELECT value FROM settings WHERE key = ?').get(safeKey);
  } catch (error) {
    // Base bloqueada, ilegible o sin migrar: la UI se dibuja igual.
    console.error(`[prefs] no se pudo leer "${safeKey}":`, errorMessage(error));
    return resolveFallback();
  }

  const stored = row as { value?: string | null } | undefined;
  if (!stored || stored.value === null || stored.value === undefined) {
    return resolveFallback();
  }

  try {
    return JSON.parse(stored.value) as unknown;
  } catch (error) {
    // Fila escrita por una version anterior o editada a mano. Se ignora en
    // vez de propagar: perder una preferencia es trivial, no abrir no lo es.
    console.error(`[prefs] valor corrupto en "${safeKey}":`, errorMessage(error));
    return resolveFallback();
  }
}

/**
 * Guarda una preferencia. Devuelve el valor efectivamente almacenado.
 *
 * A diferencia de `get`, esta funcion SI lanza: si el usuario cambia un ajuste
 * y no se puede guardar, la UI tiene que poder decirlo.
 */
function set<T>(key: string, value: T): T {
  const safeKey = assertKey(key);
  const json = serialize(value);

  stmt(`
    INSERT INTO settings (key, value, updated_at)
    VALUES (@key, @value, datetime('now'))
    ON CONFLICT (key) DO UPDATE SET
      value      = @value,
      updated_at = datetime('now')
  `).run({ key: safeKey, value: json });

  return JSON.parse(json) as T;
}

/**
 * Mezcla cambios sobre una preferencia de tipo objeto y devuelve el resultado.
 *
 * La mezcla es superficial a proposito: las preferencias son mapas planos de
 * ajustes y una fusion profunda haria imposible borrar una clave anidada.
 * Si el valor guardado no es un objeto plano (o no existe) se parte de `{}`.
 */
function update(key: string, changes: UnknownRecord): UnknownRecord {
  const safeKey = assertKey(key);

  if (!isPlainObject(changes)) {
    throw new TypeError('Los cambios de una preferencia deben ser un objeto.');
  }

  const current = get<UnknownRecord>(safeKey, {});
  const base = isPlainObject(current) ? current : {};

  return set(safeKey, { ...base, ...changes });
}

/** Borra una preferencia. Devuelve true si existia. */
function remove(key: string): boolean {
  const safeKey = assertKey(key);
  const info = stmt('DELETE FROM settings WHERE key = ?').run(safeKey);
  return info.changes > 0;
}

/**
 * Todas las preferencias guardadas, como objeto plano.
 *
 * Las filas ilegibles se saltan en lugar de tumbar la lectura completa.
 */
function all(): UnknownRecord {
  let rows;
  try {
    rows = stmt('SELECT key, value FROM settings ORDER BY key').all();
  } catch (error) {
    console.error('[prefs] no se pudo listar:', errorMessage(error));
    return {};
  }

  const result: UnknownRecord = {};
  for (const row of rows as Array<{ key: string; value: string | null }>) {
    try {
      result[row.key] = row.value === null ? null : JSON.parse(row.value);
    } catch (error) {
      console.error(`[prefs] valor corrupto en "${row.key}":`, errorMessage(error));
    }
  }
  return result;
}

module.exports = {
  DEFAULTS,
  MAX_KEY_LENGTH,
  MAX_VALUE_BYTES,
  get,
  set,
  update,
  remove,
  all,
  getDefault,
  resetCache,
};
