'use strict';

import { el } from './dom.js';
import { labeledIcon, type IconName } from './icons.js';
import { dropdownClosed, openDropdown, registerDropdown, type DropdownCloseReason } from './dropdowns.js';

export type FloatingMenuAction = {
  label: string;
  icon?: IconName;
  danger?: boolean;
  /** Se muestra pero no se puede elegir (p.ej. una version que aun procesa). */
  disabled?: boolean;
  /** Convierte la opcion en una eleccion: true marca la actual con ✓. */
  checked?: boolean;
  /** Texto secundario a la derecha, mas discreto que la etiqueta. */
  meta?: string;
  /** Punto de color junto a la etiqueta; `dotLabel` lo describe a lectores de pantalla. */
  dotLabel?: string | undefined;
  run: () => void | Promise<unknown>;
};

export type FloatingMenuEntry =
  | FloatingMenuAction
  | { separator: true; label?: never; icon?: never; danger?: never; run?: never }
  | null
  | undefined;

let openMenu: HTMLElement | null = null;
let menuAnchor: HTMLElement | null = null;
let contextPoint: { x: number; y: number } | null = null;

function positionOpenMenu(): void {
  if (!openMenu || !menuAnchor || !menuAnchor.isConnected) {
    closeFloatingMenu();
    return;
  }

  const menu = openMenu.getBoundingClientRect();
  const margin = 8;
  if (contextPoint) {
    openMenu.style.top = `${Math.round(Math.max(margin, Math.min(contextPoint.y, window.innerHeight - menu.height - margin)))}px`;
    openMenu.style.left = `${Math.round(Math.max(margin, Math.min(contextPoint.x, window.innerWidth - menu.width - margin)))}px`;
    return;
  }
  const anchor = menuAnchor.getBoundingClientRect();
  const below = anchor.bottom + 6;
  const above = anchor.top - menu.height - 6;
  const top = below + menu.height <= window.innerHeight - margin
    ? below
    : Math.max(margin, above);
  const left = Math.min(
    window.innerWidth - menu.width - margin,
    Math.max(margin, anchor.right - menu.width)
  );
  openMenu.style.top = `${Math.round(top)}px`;
  openMenu.style.left = `${Math.round(left)}px`;
}

export function closeFloatingMenu(reason: DropdownCloseReason = 'switch'): void {
  const anchor = menuAnchor;
  anchor?.setAttribute('aria-expanded', 'false');
  openMenu?.remove();
  openMenu = null;
  menuAnchor = null;
  contextPoint = null;
  dropdownClosed('floating-menu');
  if (reason === 'escape') anchor?.focus();
}

registerDropdown('floating-menu', closeFloatingMenu);

function buildMenu(actions: FloatingMenuEntry[], ownerKey: string, withIcons: boolean): HTMLElement {
  const menu = el('div', 'entry-menu');
  menu.dataset.owner = ownerKey;
  menu.setAttribute('role', 'menu');
  menu.tabIndex = -1;
  menu.addEventListener('click', (inner) => inner.stopPropagation());

  for (const action of actions) {
    if (!action) continue;
    if ('separator' in action) {
      const separator = el('div', 'entry-menu-separator');
      separator.setAttribute('role', 'separator');
      menu.appendChild(separator);
      continue;
    }
    const item = el('button', action.danger ? 'is-danger' : null);
    const isChoice = typeof action.checked === 'boolean';
    if (isChoice) {
      item.classList.add('entry-menu-choice');
      item.appendChild(el('span', 'entry-menu-check', action.checked ? '✓' : ''));
    }
    if (withIcons && action.icon) item.appendChild(labeledIcon(action.icon, action.label));
    else if (isChoice || action.meta || action.dotLabel) item.appendChild(el('span', 'entry-menu-label', action.label));
    else item.textContent = action.label;
    if (action.dotLabel) {
      const dot = el('span', 'entry-menu-dot');
      dot.title = action.dotLabel;
      item.appendChild(dot);
    }
    if (action.meta) item.appendChild(el('span', 'entry-menu-meta', action.meta));
    item.type = 'button';
    item.disabled = Boolean(action.disabled);
    item.setAttribute('role', isChoice ? 'menuitemradio' : 'menuitem');
    if (isChoice) item.setAttribute('aria-checked', String(action.checked));
    const spoken = [action.label, action.dotLabel, action.meta].filter(Boolean).join(', ');
    if (spoken !== action.label) item.setAttribute('aria-label', spoken);
    item.addEventListener('click', () => {
      closeFloatingMenu();
      void action.run();
    });
    menu.appendChild(item);
  }

  menu.addEventListener('keydown', (event) => {
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)'));
    if (!items.length) return;
    const current = Math.max(0, items.indexOf(document.activeElement as HTMLButtonElement));
    let target: HTMLButtonElement | undefined;
    if (event.key === 'ArrowDown') target = items[(current + 1) % items.length];
    else if (event.key === 'ArrowUp') target = items[(current - 1 + items.length) % items.length];
    else if (event.key === 'Home') target = items[0];
    else if (event.key === 'End') target = items[items.length - 1];
    if (!target) return;
    event.preventDefault();
    target.focus();
  });
  return menu;
}

export function attachFloatingMenu(button: HTMLButtonElement,
  actions: FloatingMenuEntry[] | (() => FloatingMenuEntry[]), ownerKey: string): void {
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    const wasOpen = openMenu?.dataset.owner === ownerKey;
    closeFloatingMenu();
    if (wasOpen) return;
    openDropdown('floating-menu');

    const menu = buildMenu(typeof actions === 'function' ? actions() : actions, ownerKey, true);

    document.body.appendChild(menu);
    openMenu = menu;
    menuAnchor = button;
    contextPoint = null;
    button.setAttribute('aria-expanded', 'true');
    positionOpenMenu();
  });
}

export function openContextMenu(anchor: HTMLElement, actions: FloatingMenuEntry[], ownerKey: string,
  point: { x: number; y: number }): void {
  closeFloatingMenu();
  openDropdown('floating-menu');
  const menu = buildMenu(actions, ownerKey, false);
  document.body.appendChild(menu);
  openMenu = menu;
  menuAnchor = anchor;
  contextPoint = point;
  positionOpenMenu();
  menu.querySelector<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)')?.focus();
}

export function attachContextMenu(target: HTMLElement, actions: () => FloatingMenuEntry[], ownerKey: string): void {
  let timer: number | null = null;
  let start: { x: number; y: number } | null = null;
  let suppressClick = false;
  const cancel = (): void => {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    start = null;
  };
  const show = (x: number, y: number): void => {
    const entries = actions().filter(Boolean);
    if (!entries.length) return;
    if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
    openContextMenu(target, entries, ownerKey, { x, y });
  };

  target.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
    cancel();
    show(event.clientX, event.clientY);
  });
  target.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' || event.button !== 0) return;
    event.stopPropagation();
    start = { x: event.clientX, y: event.clientY };
    timer = window.setTimeout(() => {
      timer = null;
      suppressClick = true;
      show(event.clientX, event.clientY);
    }, 550);
  });
  target.addEventListener('pointermove', (event) => {
    if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 8) return;
    cancel();
  });
  target.addEventListener('pointerup', cancel);
  target.addEventListener('pointercancel', cancel);
  target.addEventListener('click', (event) => {
    if (!suppressClick) return;
    suppressClick = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  target.addEventListener('keydown', (event) => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = target.getBoundingClientRect();
    show(rect.left + Math.min(28, rect.width / 2), rect.top + Math.min(28, rect.height / 2));
  });
}

document.addEventListener('click', () => closeFloatingMenu());
document.addEventListener('scroll', positionOpenMenu, true);
window.addEventListener('resize', positionOpenMenu);
