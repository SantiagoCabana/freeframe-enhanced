'use strict';

import { clear, el } from './dom.js';

/**
 * Red de seguridad de la interfaz.
 *
 * Un error sin capturar no mata al renderer: deja la pagina a medio pintar,
 * que es exactamente el sintoma de "pantalla en blanco" que se reporto. Aqui
 * se registra el fallo y se pinta algo visible con una salida clara, porque
 * una ventana vacia no le dice nada al usuario y le hace perder la cola.
 */

const OVERLAY_ID = 'ui-recovery-overlay';
let shown = false;
let reported = 0;

function detailOf(value: unknown): string {
  if (value instanceof Error) return value.stack || value.message;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Deja rastro en `errores.txt` para poder diagnosticar despues.
 * Se limita a 5 por sesion: un error en un bucle de render podria inundar el
 * archivo y tapar justo la entrada que importa.
 */
function logFailure(origin: string, detail: string): void {
  if (reported >= 5) return;
  reported += 1;
  try {
    void window.api.logs.write({
      level: 'error',
      source: 'Interfaz',
      message: 'La interfaz encontró un error inesperado.',
      detail: `${origin}: ${detail}`.slice(0, 2000)
    });
  } catch {
    // Si ni el registro responde, lo visible en pantalla es lo que queda.
  }
}

/** Pantalla de recuperacion dentro del renderer, sin recargar nada. */
function showOverlay(): void {
  if (shown || document.getElementById(OVERLAY_ID)) return;
  shown = true;

  const overlay = el('div', 'ui-recovery');
  overlay.id = OVERLAY_ID;
  overlay.setAttribute('role', 'alertdialog');
  overlay.setAttribute('aria-live', 'assertive');

  const card = el('div', 'ui-recovery-card');
  card.appendChild(el('h2', null, 'Algo falló en la pantalla'));
  card.appendChild(el('p', null,
    'La aplicación sigue abierta y tu cola está guardada. Vuelve a cargar la '
    + 'vista para continuar; si estabas subiendo videos, pulsa Reanudar en el '
    + 'panel de actividad.'));

  const actions = el('div', 'ui-recovery-actions');
  const retry = el('button', 'btn-primary', 'Volver a cargar');
  retry.type = 'button';
  retry.addEventListener('click', () => {
    window.location.reload();
  });
  const dismiss = el('button', 'btn-secondary', 'Seguir sin recargar');
  dismiss.type = 'button';
  dismiss.addEventListener('click', () => {
    overlay.remove();
    shown = false;
  });
  actions.appendChild(retry);
  actions.appendChild(dismiss);
  card.appendChild(actions);
  overlay.appendChild(card);

  document.body.appendChild(overlay);
  retry.focus();
}

/**
 * Si el panel visible quedo sin contenido, el aviso flotante no basta: hay que
 * dejar algo dentro del panel para que la ventana no parezca vacia.
 */
function fillEmptyPanel(): void {
  try {
    const panels = document.querySelectorAll<HTMLElement>('.tab-panel.is-active');
    for (const panel of panels) {
      if (panel.hidden) continue;
      if (panel.textContent && panel.textContent.trim().length > 0) continue;
      clear(panel);
      panel.appendChild(el('p', 'empty-hint',
        'No se pudo dibujar esta vista. Usa «Volver a cargar» para reintentar.'));
    }
  } catch {
    // Mejor el aviso flotante solo que tumbar el propio manejador.
  }
}

function handle(origin: string, value: unknown): void {
  logFailure(origin, detailOf(value));
  fillEmptyPanel();
  showOverlay();
}

/**
 * Envuelve una funcion para que su fallo nunca escale.
 * Se usa en los puntos donde un error cortaba la cadena entera: el cambio de
 * pestana y los avisos de la cola de publicaciones.
 */
export function guarded<A extends unknown[]>(
  origin: string,
  run: (...args: A) => unknown
): (...args: A) => void {
  return (...args: A): void => {
    try {
      const result = run(...args);
      if (result instanceof Promise) {
        result.catch((error: unknown) => handle(origin, error));
      }
    } catch (error) {
      handle(origin, error);
    }
  };
}

export function init(): void {
  window.addEventListener('error', (event: ErrorEvent) => {
    handle('error', event.error ?? event.message);
  });
  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    handle('unhandledrejection', event.reason);
  });
}

/** Solo para las pruebas: confirma que el aviso existe sin abrir la app. */
export function overlayId(): string {
  return OVERLAY_ID;
}
