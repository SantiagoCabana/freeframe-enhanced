/**
 * Comparacion de versiones y validacion de lo que responde el servidor.
 *
 * Se separa del servicio porque es la parte que decide si alguien ve un aviso:
 * conviene poder probarla entera sin red, sin Electron y sin temporizadores.
 */

/** Tres numeros separados por punto, igual que la version del instalador. */
const VERSION_RE = /^\d+\.\d+\.\d+$/;

/** Solo el Drive del equipo, aunque el servidor diga otra cosa. */
const DRIVE_URL_RE = /^https:\/\/(drive|docs)\.google\.com\//i;

/**
 * O las releases de este repositorio. Los segmentos `.` y `..` se rechazan:
 * el navegador los resolveria hacia otro repositorio de GitHub.
 */
const RELEASES_URL_RE = /^https:\/\/github\.com\/SantiagoCabana\/freeframe-enhanced\/releases(?:\/(?!\.{1,2}(?:\/|$))[A-Za-z0-9._-]+)*\/?$/;

function isDownloadUrl(url: string): boolean {
  return DRIVE_URL_RE.test(url) || RELEASES_URL_RE.test(url);
}

const MAX_NOTES = 280;

export interface PublishedVersion {
  version: string;
  url: string;
  notes: string | null;
}

/**
 * Compara numero a numero, nunca como texto: `1.0.10` es mayor que `1.0.9`
 * aunque alfabeticamente sea lo contrario.
 */
export function isNewer(published: string, current: string): boolean {
  if (!VERSION_RE.test(published) || !VERSION_RE.test(current)) return false;
  const left = published.split('.').map(Number);
  const right = current.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const a = left[i] ?? 0;
    const b = right[i] ?? 0;
    if (a !== b) return a > b;
  }
  return false;
}

/**
 * Normaliza la respuesta del servidor y descarta la que no cumpla.
 *
 * El enlace se revalida aqui aunque el sidecar ya lo valide: este es el lado
 * que acaba abriendo el navegador del usuario, asi que no delega la decision.
 * Devuelve null ante cualquier duda, para no mostrar un aviso que no se pueda
 * seguir.
 */
export function parsePublished(payload: unknown): PublishedVersion | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const record = payload as Record<string, unknown>;
  const version = typeof record.version === 'string' ? record.version.trim() : '';
  const url = typeof record.url === 'string' ? record.url.trim() : '';
  const notes = typeof record.notes === 'string' ? record.notes.replace(/\s+/g, ' ').trim() : '';
  if (!VERSION_RE.test(version) || !isDownloadUrl(url)) return null;
  return { version, url, notes: notes ? notes.slice(0, MAX_NOTES) : null };
}

/** Puerta final antes de `shell.openExternal`. */
export function isAllowedUrl(url: string): boolean {
  return isDownloadUrl(url);
}
