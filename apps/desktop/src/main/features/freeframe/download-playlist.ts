import type { DownloadQuality } from '../../../shared/contracts/downloads.js';

export interface Variant extends DownloadQuality { uri: string }
export interface MediaPlaylist { lines: string[]; segments: { line: number; uri: string; duration: number }[]; duration: number }

/** Carries the rejected address so the log can name it without the caller rebuilding it. */
export class DownloadUrlError extends Error {
  constructor(message: string, readonly target: string) { super(message); }
}

/** Host and path only: query strings carry stream tokens and storage signatures. */
export function describeUrl(value: string): string {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch {
    return '[dirección ilegible]';
  }
}

function parsed(reference: string, base: string): URL {
  let url: URL;
  try {
    url = new URL(reference, base);
  } catch {
    throw new DownloadUrlError('La dirección del video no se pudo interpretar.', String(reference).slice(0, 120));
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new DownloadUrlError('La dirección del video no usa una conexión segura.', describeUrl(url.href));
  }
  return url;
}

/** Re-checks an address already resolved, so a retry cannot relax the first rule. */
export function secureUrl(value: string): string {
  return parsed(value, value).href;
}

/**
 * The master playlist is the only address on a whitelist: it must belong to the
 * proxy of the authenticated API, the same rule the thumbnail capture applies.
 */
export function masterUrl(reference: string, baseUrl: string): string {
  const base = new URL(`${String(baseUrl).replace(/\/+$/, '')}/`);
  const url = parsed(reference, base.href);
  if (url.origin !== base.origin || !url.pathname.startsWith('/stream/hls/')) {
    throw new DownloadUrlError('La dirección del video no pertenece al proxy seguro de FreeFrame.', describeUrl(url.href));
  }
  return url.href;
}

/**
 * Nested references are trusted through the master, which arrived over an
 * authenticated call: the player resolves them exactly the same way. Restricting
 * them to a fixed path was wrong, because the proxy is free to rewrite them or to
 * point at storage. The stream token is inherited only inside the same origin, so
 * a presigned storage address can never receive our credentials.
 */
export function childUrl(reference: string, parent: string): string {
  if (!reference) throw new DownloadUrlError('La lista del video no indica dónde está el contenido.', describeUrl(parent));
  const url = parsed(reference, parent);
  const base = new URL(parent);
  if (url.origin === base.origin && !url.searchParams.has('token') && base.searchParams.has('token')) {
    url.searchParams.set('token', base.searchParams.get('token')!);
  }
  return url.href;
}

function attributes(line: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const match of line.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) {
    if (match[1] && match[2] !== undefined) result.set(match[1], match[2].replace(/^"|"$/g, ''));
  }
  return result;
}

export function variants(text: string): Variant[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => line.trim());
  if (lines[0] !== '#EXTM3U') throw new Error('El servidor no devolvió una lista HLS válida.');
  const result: Variant[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
    const attrs = attributes(line);
    if (attrs.has('AUDIO') || attrs.has('VIDEO')) {
      throw new Error('Este video usa pistas separadas; todavía no admite descarga MP4.');
    }
    const dimensions = /^(\d+)x(\d+)$/.exec(attrs.get('RESOLUTION') || '');
    const width = dimensions ? Number(dimensions[1]) : null;
    const height = dimensions ? Number(dimensions[2]) : null;
    const uri = lines[++i];
    if (!uri || uri.startsWith('#')) throw new Error('La lista de calidades está incompleta.');
    const bandwidth = Number(attrs.get('AVERAGE-BANDWIDTH') || attrs.get('BANDWIDTH'));
    result.push({ id: String(result.length), label: width && height ? `${Math.min(width, height)}p (${width} × ${height})` : `Calidad ${result.length + 1}`,
      width, height, bandwidth: Number.isFinite(bandwidth) && bandwidth > 0 ? bandwidth : null, uri });
  }
  if (!result.length) {
    mediaPlaylist(text);
    result.push({ id: '0', label: 'Calidad original disponible', width: null, height: null, bandwidth: null, uri: '' });
  }
  return result;
}

/** Fail closed for unsupported HLS features rather than silently dropping media. */
export function mediaPlaylist(text: string): MediaPlaylist {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => line.trim());
  if (lines[0] !== '#EXTM3U' || !lines.includes('#EXT-X-ENDLIST')) {
    throw new Error('Solo se pueden descargar videos completos, no emisiones en directo.');
  }
  const segments: MediaPlaylist['segments'] = [];
  let duration: number | null = null;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (/URI\s*=/.test(line) || /^#EXT-X-(KEY|MAP|BYTERANGE|GAP|DISCONTINUITY|STREAM-INF|PART|PRELOAD-HINT|DEFINE|SESSION-KEY)(:|$)/.test(line)) {
      throw new Error('Este formato HLS no admite todavía descarga MP4 segura.');
    }
    if (line.startsWith('#EXTINF:')) {
      if (duration !== null) throw new Error('Falta un segmento del video.');
      duration = Number(line.slice(8).split(',')[0]);
      if (!Number.isFinite(duration) || duration <= 0) throw new Error('Duración de segmento inválida.');
    } else if (line && !line.startsWith('#')) {
      if (duration === null) throw new Error('La lista de segmentos es inválida.');
      segments.push({ line: i, uri: line, duration });
      duration = null;
    }
  }
  if (duration !== null || !segments.length) throw new Error('La lista del video está incompleta.');
  return { lines, segments, duration: segments.reduce((total, segment) => total + segment.duration, 0) };
}
