/**
 * Avisos de la Biblioteca.
 *
 * Las confirmaciones y pistas aparecen unos segundos y desaparecen solas;
 * los errores ademas quedan en el registro de actividad para revisarlos
 * despues. Los contadores de una carpeta viven aparte, junto a las migas.
 */

import { record } from '../../../core/activity-log.js';
import { summaryNode, toastNode } from './dom-refs.js';

const TOAST_MS = 3500;
const ERROR_TOAST_MS = 6000;

let toastTimer: number | null = null;

function hideToast(): void {
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = null;
  toastNode.hidden = true;
  toastNode.textContent = '';
}

function showToast(message: string, tone: 'info' | 'error'): void {
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastNode.textContent = message;
  toastNode.classList.toggle('is-error', tone === 'error');
  toastNode.hidden = false;
  toastTimer = window.setTimeout(hideToast, tone === 'error' ? ERROR_TOAST_MS : TOAST_MS);
}

/** Aviso pasajero que no se guarda en el registro. Vacio lo oculta. */
export function report(message: string | null | undefined): void {
  if (!message) {
    hideToast();
    return;
  }
  showToast(message, 'info');
}

type ErrorOptions = { level?: 'error' | 'warning'; log?: boolean };

/**
 * Error visible que tambien queda en el registro de actividad. `log: false`
 * evita duplicarlo cuando el proceso principal ya lo registro.
 */
export function reportError(message: string | null | undefined, { level = 'error', log = true }: ErrorOptions = {}): void {
  const text = message || 'Ocurrió un error inesperado.';
  showToast(text, 'error');
  if (!log) return;
  void Promise.resolve()
    .then(() => record(level, 'Biblioteca', text))
    .catch(() => { /* el registro no debe romper la vista */ });
}

/** Contadores de la carpeta abierta; null los oculta. */
export function setCounts(text: string | null): void {
  summaryNode.textContent = text || '';
  summaryNode.hidden = !text;
}
