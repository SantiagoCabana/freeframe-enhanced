/**
 * Barra de vista, filtro y orden.
 */

import { icon } from '../../../core/icons.js';
import { sortLibraryEntries, type FavoriteType, type SortableEntry } from '../uploads-model.js';
import { filterSelect, sortSelect, viewGridBtn, viewListBtn } from './dom-refs.js';
import { isFavorite } from './preferences.js';
import { viewPrefs } from './state.js';

// -------------------------------------------------------------------------
// Barra de vista, filtro y orden
// -------------------------------------------------------------------------

export function syncToolbarControls(): void {
  const isGrid = viewPrefs.mode === 'grid';
  if (!viewGridBtn.firstElementChild) viewGridBtn.replaceChildren(icon('grid'));
  if (!viewListBtn.firstElementChild) viewListBtn.replaceChildren(icon('list'));
  viewGridBtn.classList.toggle('is-active', isGrid);
  viewListBtn.classList.toggle('is-active', !isGrid);
  viewGridBtn.setAttribute('aria-pressed', String(isGrid));
  viewListBtn.setAttribute('aria-pressed', String(!isGrid));
  filterSelect.value = viewPrefs.filter;
  sortSelect.value = viewPrefs.sort;
}

/**
 * Fecha comparable de un elemento.
 *
 * `updated_at` es lo que de verdad refleja "modificado": `created_at` no se
 * mueve al renombrar ni al subir una version nueva, y ordenar por el dejaba
 * arriba videos que nadie tocaba hace meses.
 */
/**
 * Ordena una lista segun la preferencia activa, con los favoritos siempre
 * arriba: si alguien se tomo el trabajo de marcar algo, esperarlo en el
 * primer renglon es mas util que respetar el orden a rajatabla.
 */
export function sortEntries<T extends SortableEntry>(items: T[], type: FavoriteType): T[] {
  return sortLibraryEntries(items, type, viewPrefs, isFavorite);
}
