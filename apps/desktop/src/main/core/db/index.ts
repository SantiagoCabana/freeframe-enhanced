'use strict';

const path = require('path');
const fs = require('fs');
const { app } = require('electron');
const { MIGRATIONS, LATEST_VERSION } = require('./schema');
import type DatabaseType from 'better-sqlite3';

const DB_FILE = 'library.db';

type DatabaseConstructor = typeof import('better-sqlite3');
type SqliteError = Error & { code?: string };

let db: DatabaseType.Database | null = null;

/** Ruta del archivo de base de datos. */
function getDbPath() {
  return path.join(app.getPath('userData'), DB_FILE);
}

/**
 * Distingue una base realmente danada de otros fallos (modulo nativo mal
 * compilado, permisos, disco lleno). Archivar la base ante cualquier error
 * seria destruir el historial del usuario por un problema ajeno.
 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? 'Error desconocido');
}

function isCorruptionError(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error
    ? String((error as SqliteError).code ?? '')
    : '';
  if (code.startsWith('SQLITE_')) {
    return (
      code === 'SQLITE_CORRUPT' ||
      code === 'SQLITE_NOTADB' ||
      code === 'SQLITE_FORMAT'
    );
  }

  const message = errorMessage(error).toLowerCase();
  return (
    message.includes('file is not a database') ||
    message.includes('malformed') ||
    message.includes('database disk image')
  );
}

/**
 * Aplica las migraciones pendientes segun `PRAGMA user_version`.
 * Cada migracion corre dentro de su propia transaccion.
 */
function migrate(database: DatabaseType.Database): number {
  const current = database.pragma('user_version', { simple: true }) as number;

  if (current > LATEST_VERSION) {
    throw new Error(
      `La base de datos es de una version mas nueva (${current}) que la app (${LATEST_VERSION}).`
    );
  }

  for (let version = current; version < LATEST_VERSION; version += 1) {
    const sql = MIGRATIONS[version];
    const run = database.transaction(() => {
      if (!sql) throw new Error(`Falta la migracion ${version + 1}.`);
      database.exec(sql);
      database.pragma(`user_version = ${version + 1}`);
    });
    run();
  }

  return database.pragma('user_version', { simple: true }) as number;
}

/**
 * Abre la base (singleton) y deja el esquema al dia.
 * Si el archivo esta corrupto se archiva y se crea uno nuevo: perder el
 * historial es preferible a que la app no arranque.
 */
function getDb(): DatabaseType.Database {
  if (db) return db;

  const Database = require('better-sqlite3') as DatabaseConstructor;
  const dbPath = getDbPath();

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  try {
    // SQLite abre el archivo de forma perezosa: el constructor no falla
    // aunque este danado. El error recien aparece al tocar la base, por eso
    // configurar y migrar entran en el mismo bloque protegido.
    db = openAndPrepare(Database, dbPath);
  } catch (error) {
    // Un modulo nativo mal compilado o un problema de permisos se propagan
    // tal cual: archivar la base ahi seria borrar datos por un fallo ajeno.
    if (!isCorruptionError(error)) {
      db = null;
      throw error;
    }

    archiveCorruptDb(dbPath, error);
    db = openAndPrepare(Database, dbPath);
  }

  return db;
}

/**
 * Abre la conexion, aplica los PRAGMA y deja el esquema al dia.
 * Si algo falla cierra la conexion antes de propagar, para no dejar
 * el archivo tomado (critico en Windows, donde bloquea el renombrado).
 */
function openAndPrepare(Database: DatabaseConstructor, dbPath: string): DatabaseType.Database {
  const connection = new Database(dbPath);

  try {
    // WAL: permite leer mientras se escribe y sobrevive mejor a cierres bruscos.
    connection.pragma('journal_mode = WAL');
    connection.pragma('synchronous = NORMAL');
    connection.pragma('foreign_keys = ON');
    migrate(connection);
  } catch (error) {
    try {
      connection.close();
    } catch {
      // Si ni siquiera cierra, el error original es el que importa.
    }
    throw error;
  }

  return connection;
}

/** Renombra la base ilegible junto con sus archivos WAL. */
function archiveCorruptDb(dbPath: string, cause: unknown): void {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = `${dbPath}.corrupt-${stamp}`;

  try {
    if (fs.existsSync(dbPath)) fs.renameSync(dbPath, backup);
    for (const suffix of ['-wal', '-shm']) {
      const extra = `${dbPath}${suffix}`;
      if (fs.existsSync(extra)) fs.rmSync(extra, { force: true });
    }
    console.error(`[db] base ilegible, archivada en ${backup}:`, errorMessage(cause));
  } catch (renameError) {
    console.error('[db] no se pudo archivar la base danada:', errorMessage(renameError));
  }
}

/** Cierra la base. Se llama al salir de la app. */
function closeDb(): void {
  if (!db) return;
  try {
    db.close();
  } catch (error) {
    console.error('[db] error al cerrar:', errorMessage(error));
  }
  db = null;
}

module.exports = {
  DB_FILE,
  getDb,
  getDbPath,
  closeDb,
  migrate,
};
