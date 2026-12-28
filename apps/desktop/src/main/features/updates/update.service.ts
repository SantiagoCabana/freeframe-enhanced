/**
 * Aviso de version nueva.
 *
 * El equipo usa ejecutables portables repartidos a mano, asi que nadie se
 * entera de una version nueva salvo que alguien avise. Este servicio pregunta
 * al sidecar que version se publico y deja que la interfaz muestre el aviso.
 *
 * Es deliberadamente silencioso: si el servidor no responde, o responde algo
 * que no cumple, no hay aviso y tampoco error visible. Un fallo al consultar
 * no es un problema del usuario, que esta trabajando con su version actual.
 */

import { app, BrowserWindow, shell } from 'electron';
import type { UpdateStatus } from '../../../shared/contracts/updates.js';
import { isAllowedUrl, isNewer, parsePublished } from './update-check';
import type { PublishedVersion } from './update-check';

const serverConfig = require('../../core/server-config');
const activityLog = require('../../core/activity-log');

/** Seis horas: suficiente para que una version nueva llegue el mismo dia. */
const INTERVAL_MS = 6 * 60 * 60 * 1000;

/** El arranque ya hace bastante trabajo; la consulta puede esperar un poco. */
const FIRST_DELAY_MS = 20_000;

const TIMEOUT_MS = 8_000;

let timer: NodeJS.Timeout | null = null;
let published: PublishedVersion | null = null;
let stopped = false;
let announced = '';
let unsubscribeServer: (() => void) | null = null;

function current(): string {
  return app.getVersion();
}

export function status(): UpdateStatus {
  const newer = published && isNewer(published.version, current()) ? published : null;
  return {
    current: current(),
    available: newer ? newer.version : null,
    url: newer ? newer.url : null,
    notes: newer ? newer.notes : null
  };
}

/** Avisa a las ventanas abiertas. Solo cuando la version anunciada cambia. */
function publish(): void {
  const snapshot = status();
  const digest = `${snapshot.current}:${snapshot.available ?? ''}`;
  if (digest === announced) return;
  announced = digest;
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('updates:changed', snapshot);
  }
}

/** Empuja el estado a una ventana que acaba de cargar. */
export function sendSnapshot(): void {
  const snapshot = status();
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('updates:changed', snapshot);
  }
}

async function check(): Promise<void> {
  if (stopped) return;
  const before = status().available;
  const server: string | null = serverConfig.apiUrl();
  if (!server) {
    // Sin servidor configurado no hay a quien preguntar.
    published = null;
    publish();
    return;
  }
  try {
    const response = await fetch(`${server}/hls-ingest/desktop-version`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'manual'
    });
    if (!response.ok) {
      await response.body?.cancel();
      published = null;
      publish();
      return;
    }
    published = parsePublished(await response.json());
  } catch {
    // Sin conexion, sin servidor o con una respuesta ilegible: se deja el
    // estado anterior y se reintenta en el siguiente ciclo.
    return;
  }
  const after = status().available;
  if (after && after !== before) {
    activityLog.info('Actualizaciones', 'Hay una version nueva disponible.', null, {
      instalada: current(),
      publicada: after
    });
  }
  publish();
}

export function start(): void {
  if (timer || stopped) return;
  // Al cambiar de servidor, la version publicada que se conocia ya no vale.
  unsubscribeServer ??= serverConfig.onChange(() => { void check(); });
  timer = setTimeout(() => {
    timer = null;
    void check().finally(() => {
      if (stopped) return;
      timer = setInterval(() => { void check(); }, INTERVAL_MS);
    });
  }, FIRST_DELAY_MS);
}

export function stop(): void {
  stopped = true;
  unsubscribeServer?.();
  unsubscribeServer = null;
  if (timer) {
    clearTimeout(timer);
    clearInterval(timer);
    timer = null;
  }
}

/**
 * Abre el enlace de la version publicada.
 *
 * No acepta una direccion de la interfaz: usa la que guarda el servicio y la
 * revalida, para que un enlace manipulado no pueda convertirse en un
 * `openExternal` hacia cualquier sitio.
 */
export async function open(): Promise<{ opened: boolean }> {
  const target = status().url;
  if (!target || !isAllowedUrl(target)) return { opened: false };
  await shell.openExternal(target);
  return { opened: true };
}
