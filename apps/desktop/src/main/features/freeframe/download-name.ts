/**
 * Nombre de archivo sugerido al guardar un video.
 *
 * El nombre viene del título que el usuario le puso en FreeFrame, así que puede
 * traer cualquier carácter. Windows es el límite real: rechaza `\ / : * ? " < >
 * |`, no admite nombres terminados en punto o espacio y reserva unos cuantos
 * nombres de dispositivo. Se sanea para los dos sistemas por igual para que el
 * mismo video produzca el mismo archivo en Windows y en Linux.
 */

const FORBIDDEN = /[\\/:*?"<>|]/g;
// Los controles no son visibles pero rompen igual la creación del archivo.
const CONTROL = /[\u0000-\u001f\u007f]/g;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const MAX_LENGTH = 120;
export const FALLBACK_NAME = 'video';

export function safeFileName(name: unknown): string {
  const raw = typeof name === 'string' ? name : '';
  const cleaned = raw
    .replace(CONTROL, ' ')
    .replace(FORBIDDEN, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    // Un punto final deja a Windows sin extensión reconocible.
    .replace(/[.\s]+$/, '')
    .slice(0, MAX_LENGTH)
    .replace(/[.\s]+$/, '');
  if (!cleaned || RESERVED.test(cleaned)) return FALLBACK_NAME;
  return cleaned;
}

/** Nombre completo con extensión, listo para el diálogo de guardado. */
export function suggestedFileName(name: unknown): string {
  return `${safeFileName(name)}.mp4`;
}
