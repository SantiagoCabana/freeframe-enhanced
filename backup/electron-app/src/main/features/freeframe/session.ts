'use strict';

/**
 * Persistencia de la sesion de FreeFrame.
 *
 * Los tokens se guardan cifrados con `safeStorage`, que delega en el llavero
 * del sistema operativo (DPAPI en Windows, libsecret/kwallet en Linux). Eso
 * ata el archivo a la cuenta de usuario: copiarlo a otra maquina no sirve.
 *
 * Si el cifrado no esta disponible (Linux sin llavero, por ejemplo) NO se
 * escribe nada en disco: la sesion vive solo en memoria y se pierde al cerrar
 * la app. Guardar un refresh token de siete dias en texto plano seria peor que
 * pedir la contrasena de nuevo.
 */

const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

const FILE_NAME = 'freeframe-session.bin';

export interface StoredSession {
  accessToken: string;
  refreshToken: string;
  baseUrl: string;
  ingestUrl?: string;
  email?: string;
  userId?: string;
  userName?: string | null;
  projectId?: string | null;
  projectName?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

interface TokenUpdate {
  accessToken: string;
  refreshToken?: string;
}

// La sesion en memoria es la fuente de verdad durante la ejecucion; el archivo
// solo sirve para sobrevivir a un reinicio.
let memory: StoredSession | null = null;
let loaded = false;

function sessionPath() {
  return path.join(app.getPath('userData'), FILE_NAME);
}

function canEncrypt() {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

/** Lee la sesion del disco la primera vez que se la pide. */
function load(): StoredSession | null {
  if (loaded) return memory;
  loaded = true;

  if (!canEncrypt()) return null;

  try {
    const raw = fs.readFileSync(sessionPath());
    const json = safeStorage.decryptString(raw);
    const parsed = JSON.parse(json) as unknown;
    if (!parsed || typeof parsed !== 'object') throw new Error('Sesión inválida.');
    const candidate = parsed as Partial<StoredSession>;
    if (typeof candidate.accessToken !== 'string'
      || typeof candidate.refreshToken !== 'string'
      || typeof candidate.baseUrl !== 'string') {
      throw new Error('Sesión incompleta.');
    }
    memory = candidate as StoredSession;
  } catch {
    // Archivo ausente, corrupto o cifrado con otra clave (el usuario cambio
    // de maquina o de cuenta). En todos los casos la respuesta es la misma:
    // no hay sesion, hay que volver a entrar.
    memory = null;
  }

  return memory;
}

/** Guarda la sesion. Devuelve si logro persistirla en disco. */
function save(session: StoredSession): boolean {
  memory = session;
  loaded = true;

  if (!canEncrypt()) return false;

  try {
    const buffer = safeStorage.encryptString(JSON.stringify(session));
    const target = sessionPath();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    // mode 0600: en Linux el archivo queda solo para el dueno. En Windows el
    // parametro se ignora, pero DPAPI ya ata el contenido a la cuenta.
    fs.writeFileSync(target, buffer, { mode: 0o600 });
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[freeframe] no se pudo guardar la sesion:', message);
    return false;
  }
}

/** Borra la sesion de memoria y de disco. */
function clear() {
  memory = null;
  loaded = true;
  try {
    fs.unlinkSync(sessionPath());
  } catch {
    // No existir es el estado deseado.
  }
}

/** Sesion actual o null. */
function get() {
  return load();
}

/**
 * Reemplaza solo los tokens, conservando el resto (email, baseUrl, proyecto).
 * Se usa tras un refresh, donde el servidor rota ambos tokens.
 */
function updateTokens({ accessToken, refreshToken }: TokenUpdate): StoredSession | null {
  const current = load();
  if (!current) return null;

  const next = {
    ...current,
    accessToken,
    refreshToken: refreshToken || current.refreshToken,
    updatedAt: new Date().toISOString()
  };

  save(next);
  return next;
}

/** Solo para tests: olvida lo leido y fuerza releer el archivo. */
function resetCache() {
  memory = null;
  loaded = false;
}

module.exports = {
  FILE_NAME,
  sessionPath,
  canEncrypt,
  get,
  save,
  clear,
  updateTokens,
  resetCache
};
