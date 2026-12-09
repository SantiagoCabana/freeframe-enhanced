import { open, rm } from 'node:fs/promises';
import { secureUrl, describeUrl } from './download-playlist';
import { logWarning, logError } from './download-log';

const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);
class TransferError extends Error {
  constructor(message: string, readonly retryable: boolean, readonly status: number | null = null) { super(message); }
}

/** No redirects: an authorization-bearing URL must never leave the trusted route. */
async function transfer(url: string, label: string, signal: AbortSignal,
  consume: (response: Response, signal: AbortSignal) => Promise<void>): Promise<void> {
  const safe = secureUrl(url);
  const where = describeUrl(safe);
  for (let attempt = 0; attempt < 4; attempt++) {
    signal.throwIfAborted();
    const timeout = AbortSignal.timeout(120_000);
    const combined = AbortSignal.any([signal, timeout]);
    try {
      const response = await fetch(safe, { signal: combined, redirect: 'manual' });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        logError(`El servidor redirigió ${label} y la descarga no sigue redirecciones.`,
          `HTTP ${response.status}`, { recurso: label, direccion: where, estado: response.status });
        throw new TransferError(`El servidor redirigió la descarga (HTTP ${response.status}); no se sigue por seguridad.`, false, response.status);
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new TransferError(`El servidor rechazó la descarga (HTTP ${response.status}).`, RETRYABLE.has(response.status), response.status);
      }
      await consume(response, combined);
      return;
    } catch (error: unknown) {
      signal.throwIfAborted();
      if (error instanceof TransferError && !error.retryable) {
        logError(`No se pudo obtener ${label}.`, error.message,
          { recurso: label, direccion: where, estado: error.status ?? 'sin respuesta', intento: attempt + 1 });
        throw error;
      }
      if (attempt === 3) {
        logError(`Se agotaron los intentos para ${label}.`, error instanceof Error ? error.message : null,
          { recurso: label, direccion: where, intentos: 4 });
        throw new Error('No se pudo descargar un archivo completo. Comprueba la conexión y vuelve a intentar.');
      }
      logWarning(`Reintentando ${label}.`, error instanceof Error ? error.message : null,
        { recurso: label, direccion: where, intento: attempt + 1 });
      await new Promise<void>((resolve, reject) => {
        const abort = (): void => { clearTimeout(timer); reject(new Error('Descarga cancelada.')); };
        const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, 800 * 2 ** attempt);
        signal.addEventListener('abort', abort, { once: true });
      });
    }
  }
}

export async function fetchPlaylist(url: string, label: string, signal: AbortSignal): Promise<string> {
  let text = '';
  await transfer(url, label, signal, async (response, activeSignal) => {
    if (!response.body) throw new TransferError('La lista del video está vacía.', false);
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        activeSignal.throwIfAborted();
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 8 * 1024 * 1024) throw new TransferError('La lista del video es demasiado grande.', false);
        chunks.push(value);
      }
      text = Buffer.concat(chunks).toString('utf8');
    } finally { await reader.cancel().catch(() => undefined); }
  });
  return text;
}

export async function fetchSegment(url: string, label: string, destination: string, signal: AbortSignal): Promise<number> {
  let bytes = 0;
  try {
    await transfer(url, label, signal, async (response, activeSignal) => {
      if (!response.body) throw new TransferError('El segmento está vacío.', true);
      const file = await open(destination, 'w');
      const reader = response.body.getReader();
      bytes = 0;
      try {
        while (true) {
          activeSignal.throwIfAborted();
          const { value, done } = await reader.read();
          if (done) break;
          let offset = 0;
          while (offset < value.byteLength) {
            const written = await file.write(value, offset, value.byteLength - offset);
            if (!written.bytesWritten) throw new TransferError('No se pudo escribir en el disco.', false);
            offset += written.bytesWritten;
          }
          bytes += value.byteLength;
        }
        const length = response.headers.get('content-length');
        if (!bytes || (length !== null && !response.headers.get('content-encoding') && Number(length) !== bytes)) {
          throw new TransferError('El segmento llegó incompleto.', true);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        await file.close();
      }
    });
    return bytes;
  } catch (error: unknown) {
    await rm(destination, { force: true });
    throw error;
  }
}
