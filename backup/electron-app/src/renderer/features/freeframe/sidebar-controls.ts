'use strict';

/**
 * Reglas de visibilidad de los controles de la barra lateral "Mi biblioteca".
 *
 * Vive aparte de la vista, y sin tocar el DOM, porque la regla que importa es
 * una invariante y conviene poder probarla sola. Hay un unico boton junto a la
 * marca: cambia de icono y nombre segun el estado de la barra.
 */

/**
 * Textos de los botones. Se usan como `title` y como `aria-label` para que el
 * tooltip y lo que anuncia el lector de pantalla digan exactamente lo mismo.
 */
export const SIDEBAR_LABELS = {
  open: 'Mostrar Mi biblioteca',
  close: 'Ocultar Mi biblioteca'
};

/** Ancho a partir del cual la barra deja de caber al lado del contenido. */
export const SIDEBAR_OVERLAY_QUERY = '(max-width: 900px)';

/**
 * Que se dibuja, dado si la barra aplica en esta pantalla y si esta abierta.
 *
 * @param {{ available: boolean, visible: boolean }} state
 *   `available` es false donde la barra no tiene sentido (sin sesion, o en el
 *   detalle de un video): ahi no se muestra ningun control, ni siquiera el de
 *   abrir, porque no habria nada que abrir.
 * @returns {{ sidebar: boolean, closeButton: boolean, toggleButton: boolean }}
 */
export interface SidebarState {
  available: boolean;
  visible: boolean;
}

export interface SidebarControls {
  sidebar: boolean;
  toggleButton: boolean;
  expanded: boolean;
}

export function resolveSidebarControls({ available, visible }: SidebarState): SidebarControls {
  const showSidebar = Boolean(available) && Boolean(visible);
  return {
    sidebar: showSidebar,
    toggleButton: Boolean(available),
    expanded: showSidebar
  };
}

/**
 * Estado inicial de la barra al entrar a la vista o al cruzar el ancho de
 * corte.
 *
 * En pantallas angostas la barra tapa el contenido: siempre arranca cerrada,
 * sin importar lo guardado. Abrir sola una capa que cubre la rejilla es peor
 * que pedir un clic.
 *
 * @param {{ overlay: boolean, collapsed: boolean }} state
 */
export function initialSidebarVisibility({ overlay, collapsed }: { overlay: boolean; collapsed: boolean }): boolean {
  return !overlay && !collapsed;
}

/**
 * Si el cambio se guarda en preferencias.
 *
 * Solo el escritorio persiste. Lo que se guarda es "el usuario quiere la barra
 * plegada", y abrir un cajon en el movil no es esa decision: si se guardara,
 * cerrar el cajon en el telefono dejaria la barra plegada en el escritorio la
 * proxima vez, que no es lo que el usuario pidio.
 */
export function persistsSidebarState({ overlay }: { overlay: boolean }): boolean {
  return !overlay;
}
