/**
 * Portadas estables entre navegaciones.
 *
 * El servidor firma cada miniatura de nuevo en cada listado, asi que la misma
 * imagen llega con otra URL y el navegador la descarga otra vez. Aqui se
 * recuerda la primera URL vista para cada imagen y se reutiliza mientras su
 * firma siga vigente: la imagen sale de la cache del navegador al instante.
 */

type Remembered = { url: string; validUntil: number };

const remembered = new Map<string, Remembered>();
// Margen para no entregar una firma a punto de vencer.
const EXPIRY_MARGIN_MS = 5 * 60 * 1000;
// Si la URL no dice cuando vence, se reutiliza poco tiempo.
const UNKNOWN_EXPIRY_MS = 10 * 60 * 1000;
const MAX_REMEMBERED = 2000;

/** Imagen sin la firma: dos URLs con la misma ruta son la misma imagen. */
function imageKey(ownerId: string, url: string): string {
  try {
    const parsed = new URL(url);
    return `${ownerId}|${parsed.origin}${parsed.pathname}`;
  } catch {
    return `${ownerId}|${url}`;
  }
}

/** Momento en que vence una URL firmada (S3 v4 o v2), si se puede saber. */
export function signatureExpiry(url: string, now = Date.now()): number | null {
  let params: URLSearchParams;
  try { params = new URL(url).searchParams; } catch { return null; }
  const date = params.get('X-Amz-Date');
  const seconds = Number(params.get('X-Amz-Expires'));
  if (date && Number.isFinite(seconds)) {
    const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(date);
    if (match) {
      const [y, mo, d, h, mi, s] = match.slice(1).map(Number) as [number, number, number, number, number, number];
      return Date.UTC(y, mo - 1, d, h, mi, s) + seconds * 1000;
    }
  }
  const legacy = Number(params.get('Expires'));
  if (Number.isFinite(legacy) && legacy > 0) return legacy * 1000;
  return params.toString() ? null : now + UNKNOWN_EXPIRY_MS * 6;
}

/**
 * URL de portada a usar para `ownerId`: la ya mostrada si sigue vigente, o
 * la nueva en caso contrario.
 */
export function stableCover(ownerId: string, url: string | null | undefined, now = Date.now()): string | null {
  if (!url) return null;
  const key = imageKey(ownerId, url);
  const known = remembered.get(key);
  if (known && known.validUntil > now) return known.url;
  const expiry = signatureExpiry(url, now);
  const validUntil = (expiry ?? now + UNKNOWN_EXPIRY_MS) - (expiry ? EXPIRY_MARGIN_MS : 0);
  if (remembered.size >= MAX_REMEMBERED) remembered.clear();
  if (validUntil > now) remembered.set(key, { url, validUntil });
  return url;
}

/** Olvida las portadas de un video, por ejemplo tras cambiar su miniatura. */
export function forgetCovers(ownerId: string): void {
  const prefix = `${ownerId}|`;
  for (const key of remembered.keys()) {
    if (key.startsWith(prefix)) remembered.delete(key);
  }
}

/** Ruta de la imagen sin firma, para comparar listados sin falsos cambios. */
export function coverIdentity(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url;
  }
}
