/**
 * Apariencia y orden de la lista, en la misma linea que el titulo.
 *
 * La raiz (proyectos) y el interior de los proyectos guardan cada uno su
 * propia apariencia, igual que la web.
 */

import { el } from '../../../core/dom.js';
import { dropdownClosed, openDropdown, registerDropdown } from '../../../core/dropdowns.js';
import type { FloatingMenuAction } from '../../../core/floating-menu.js';
import { icon, type IconName } from '../../../core/icons.js';
import {
  defaultDirection,
  sortLibraryEntries,
  type CardSize,
  type FavoriteType,
  type LibraryLayout,
  type SortableEntry,
  type TitleLines,
  type ViewFilter,
  type ViewMode,
  type ViewSort
} from '../uploads-model.js';
import { appearanceBtn, barNode, gridNode, sortBtn, viewControlsNode } from './dom-refs.js';
import { isFavorite, saveViewPrefs } from './preferences.js';
import { view, viewPrefs } from './state.js';
import { renderCurrentListing } from './views.js';

const SORT_LABELS: Record<ViewSort, string> = { modified: 'Fecha', name: 'Nombre' };

/** La raiz y la papelera usan la apariencia de la raiz; el resto, la de proyectos. */
export function currentLayout(): LibraryLayout {
  return view === 'root' || view === 'trash' ? viewPrefs.root : viewPrefs.project;
}

function directionLabel(sort: ViewSort, direction: LibraryLayout['direction']): string {
  if (sort === 'name') return direction === 'asc' ? 'A–Z' : 'Z–A';
  return direction === 'desc' ? 'Más reciente' : 'Más antiguo';
}

export function sortEntries<T extends SortableEntry>(items: T[], type: FavoriteType): T[] {
  return sortLibraryEntries(items, type, currentLayout(), isFavorite);
}

/** Clases de la rejilla que reflejan la apariencia elegida. */
export function applyGridLayout(): void {
  const layout = currentLayout();
  gridNode.classList.toggle('is-list', layout.mode === 'list');
  gridNode.classList.toggle('size-small', layout.size === 'small');
  gridNode.classList.toggle('size-large', layout.size === 'large');
  gridNode.classList.toggle('titles-2', layout.titleLines === 2);
  gridNode.classList.toggle('titles-3', layout.titleLines === 3);
  gridNode.classList.toggle('hide-info', !layout.showInfo);
}

function commit(): void {
  syncToolbarControls();
  void saveViewPrefs();
  renderCurrentListing();
  applyGridLayout();
  if (popover) renderPopover(popover);
}

// --- Ordenar ---------------------------------------------------------------

export function sortMenuActions(): FloatingMenuAction[] {
  const layout = currentLayout();
  return (['modified', 'name'] as ViewSort[]).map((sort) => {
    const active = layout.sort === sort;
    const action: FloatingMenuAction = {
      label: SORT_LABELS[sort],
      checked: active,
      run: () => {
        // Elegir el criterio activo invierte el sentido, como en la web.
        if (active) layout.direction = layout.direction === 'asc' ? 'desc' : 'asc';
        else {
          layout.sort = sort;
          layout.direction = defaultDirection(sort);
        }
        commit();
      }
    };
    if (active) action.meta = directionLabel(sort, layout.direction);
    return action;
  });
}

// --- Apariencia ------------------------------------------------------------

let popover: HTMLElement | null = null;

type Choice<T> = { value: T; label: string; icon?: IconName };

function choiceRow<T>(title: string, choices: Choice<T>[], current: T, apply: (value: T) => void,
  disabled = false): HTMLElement {
  const row = el('div', 'view-popover-row');
  row.appendChild(el('span', 'view-popover-label', title));
  const group = el('div', 'view-popover-choices');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', title);
  for (const choice of choices) {
    const button = el('button', 'view-popover-choice');
    button.type = 'button';
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', String(choice.value === current));
    button.classList.toggle('is-active', choice.value === current);
    button.disabled = disabled;
    if (choice.icon) {
      button.appendChild(icon(choice.icon));
      button.title = choice.label;
      button.setAttribute('aria-label', choice.label);
    } else {
      button.textContent = choice.label;
    }
    button.addEventListener('click', () => {
      if (choice.value === current) return;
      apply(choice.value);
      commit();
    });
    group.appendChild(button);
  }
  row.appendChild(group);
  return row;
}

function switchRow(title: string, checked: boolean, apply: (value: boolean) => void): HTMLElement {
  const row = el('label', 'view-popover-row view-popover-switch');
  row.appendChild(el('span', 'view-popover-label', title));
  const input = el('input');
  input.type = 'checkbox';
  input.checked = checked;
  input.addEventListener('change', () => {
    apply(input.checked);
    commit();
  });
  row.append(input, el('span', 'view-popover-toggle'));
  return row;
}

function renderPopover(node: HTMLElement): void {
  const layout = currentLayout();
  const insideProject = view !== 'root' && view !== 'trash';
  const isGrid = layout.mode === 'grid';
  node.replaceChildren(
    choiceRow<ViewMode>('Diseño', [
      { value: 'grid', label: 'Cuadrícula', icon: 'grid' },
      { value: 'list', label: 'Lista', icon: 'list' }
    ], layout.mode, (value) => { layout.mode = value; }),
    choiceRow<CardSize>('Tamaño de tarjetas', [
      { value: 'small', label: 'S' },
      { value: 'medium', label: 'M' },
      { value: 'large', label: 'L' }
    ], layout.size, (value) => { layout.size = value; }, !isGrid)
  );
  if (insideProject) {
    node.append(
      choiceRow<TitleLines>('Títulos', [
        { value: 1, label: '1 línea' },
        { value: 2, label: '2' },
        { value: 3, label: '3' }
      ], layout.titleLines, (value) => { layout.titleLines = value; }, !isGrid),
      choiceRow<ViewFilter>('Mostrar', [
        { value: 'all', label: 'Todo' },
        { value: 'folders', label: 'Carpetas' },
        { value: 'videos', label: 'Videos' }
      ], layout.filter, (value) => { layout.filter = value; })
    );
  }
  if (isGrid) node.appendChild(switchRow('Mostrar información', layout.showInfo, (value) => { layout.showInfo = value; }));
}

function positionPopover(node: HTMLElement): void {
  const anchor = appearanceBtn.getBoundingClientRect();
  const width = node.offsetWidth;
  node.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 8, anchor.left))}px`;
  node.style.top = `${anchor.bottom + 6}px`;
}

export function closeAppearance(): void {
  if (!popover) return;
  popover.remove();
  popover = null;
  appearanceBtn.setAttribute('aria-expanded', 'false');
  appearanceBtn.classList.remove('is-open');
  dropdownClosed('library-appearance');
}

function openAppearance(): void {
  openDropdown('library-appearance');
  const node = el('div', 'view-popover');
  node.setAttribute('role', 'dialog');
  node.setAttribute('aria-label', 'Apariencia');
  node.addEventListener('click', (event) => event.stopPropagation());
  renderPopover(node);
  document.body.appendChild(node);
  popover = node;
  appearanceBtn.setAttribute('aria-expanded', 'true');
  appearanceBtn.classList.add('is-open');
  positionPopover(node);
  node.querySelector<HTMLElement>('button:not(:disabled), input')?.focus();
}

export function toggleAppearance(event: Event): void {
  event.stopPropagation();
  if (popover) closeAppearance();
  else openAppearance();
}

registerDropdown('library-appearance', closeAppearance);
document.addEventListener('click', () => closeAppearance());
window.addEventListener('resize', () => { if (popover) positionPopover(popover); });

// --- Barra -----------------------------------------------------------------

export function syncToolbarControls(): void {
  const layout = currentLayout();
  // En la papelera no hay nada que ordenar y en un video no hay lista.
  const listing = view === 'root' || view === 'folder';
  viewControlsNode.hidden = !listing;
  // En la raiz todo cabe en una linea; dentro de un proyecto las migas
  // necesitan el ancho y los controles bajan a una segunda linea.
  barNode.classList.toggle('is-root', view === 'root');
  barNode.classList.toggle('is-two-rows', view === 'folder');
  if (!listing) closeAppearance();

  appearanceBtn.replaceChildren(icon('sliders'), el('span', null, 'Apariencia'));
  appearanceBtn.title = 'Apariencia';
  sortBtn.replaceChildren(
    icon('sort'),
    el('span', 'view-control-caption', 'Ordenado por'),
    el('span', 'view-control-value', `${SORT_LABELS[layout.sort]} · ${directionLabel(layout.sort, layout.direction)}`)
  );
  sortBtn.title = `Ordenado por ${SORT_LABELS[layout.sort].toLowerCase()}, ${directionLabel(layout.sort, layout.direction).toLowerCase()}`;
  if (popover) renderPopover(popover);
}
