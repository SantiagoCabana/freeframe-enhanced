'use strict';

import { closeAllDropdowns } from '../core/dropdowns.js';
import { guarded } from '../core/ui-guard.js';

/**
 * Router de pestañas.
 *
 * Las vistas no se destruyen al cambiar de pestaña: la de Convertir puede
 * tener una conversion en curso y perder su estado seria inaceptable.
 * Solo se ocultan, y la vista que se muestra recibe onShow() para
 * refrescar sus datos.
 */

type TabName = 'convert' | 'remote';
interface ViewModule {
  onShow?: () => void | Promise<void>;
  onHide?: () => void | Promise<void>;
  init?: (...args: unknown[]) => unknown;
}

const views = new Map<TabName, ViewModule>();
const ACTIVE_TAB_KEY = 'freeframe.activeTab';
let activeTab: TabName | null = null;

/**
 * Pestaña guardada de la sesión anterior.
 *
 * Cualquier valor que ya no exista cae al inicial: quien tenga guardada la
 * pestaña Historial, retirada de la aplicación, abre en Subidas en vez de
 * quedarse mirando un panel que ya no está.
 */
function savedTab(fallback: TabName): TabName {
  try {
    const saved = sessionStorage.getItem(ACTIVE_TAB_KEY);
    return saved === 'convert' || saved === 'remote' ? saved : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Registra una vista.
 * @param {string} name  identificador, coincide con data-tab
 * @param {{onShow?: Function}} view
 */
export function register(name: TabName, view: ViewModule): void {
  views.set(name, view);
}

export function getActiveTab(): TabName | null {
  return activeTab;
}

export function show(name: TabName): void {
  closeAllDropdowns('navigation');
  if (!views.has(name) || name === activeTab) return;

  const previous = activeTab ? views.get(activeTab) : null;
  // Si una vista falla al ocultarse o al mostrarse, el cambio de pestaña debe
  // completarse igual: el panel ya quedo visible y dejarlo vacio y sin aviso
  // era justo lo que se veia como pantalla en blanco.
  if (previous && typeof previous.onHide === 'function') {
    guarded('router.onHide', () => previous.onHide?.())();
  }

  for (const tabName of views.keys()) {
    const isActive = tabName === name;

    const tab = document.getElementById(`tab-${tabName}`);
    const panel = document.getElementById(`panel-${tabName}`);
    if (!tab || !panel) continue;

    tab.classList.toggle('is-active', isActive);
    if (tab.id === 'tab-remote') tab.setAttribute('aria-current', isActive ? 'page' : 'false');

    panel.classList.toggle('is-active', isActive);
    panel.hidden = !isActive;
  }

  activeTab = name;
  try { sessionStorage.setItem(ACTIVE_TAB_KEY, name); } catch { /* Continuidad opcional. */ }

  const view = views.get(name);
  if (view && typeof view.onShow === 'function') {
    guarded('router.onShow', () => view.onShow?.())();
  }
}

/** Conecta los controles de navegación y muestra la vista inicial. */
export function init(initialTab: TabName): void {
  const tabs = Array.from(document.querySelectorAll<HTMLElement>('[data-tab]'));

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const name = tab.dataset.tab as TabName | undefined;
      if (name) show(name);
    });
  });

  show(savedTab(initialTab));
}
