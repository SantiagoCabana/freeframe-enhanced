/**
 * Preferencias locales: favoritos, colores y modo de vista.
 */

import { applyFolderColorStyles, normalizeFolderColor, openFolderStyleDialog } from '../folder-style-dialog.js';
import { DEFAULT_VIEW, normalizeCustomization, normalizeViewPreferences, type Favorite, type FavoriteType } from '../uploads-model.js';
import { reportError } from './actions.js';
import { renderTree } from './sidebar-tree.js';
import { customization, setCustomization, setViewPrefs, view, viewPrefs } from './state.js';
import { syncToolbarControls } from './toolbar.js';
import { errorMessage, type SaveResult } from './types.js';
import { renderCurrentListing } from './views.js';

// --- Preferencias locales ---------------------------------------------------

const CUSTOMIZATION_KEY = 'library.customization';
const VIEW_KEY = 'library.view';

/** Compatibilidad con los nombres de color guardados por versiones anteriores. */
const LEGACY_FOLDER_COLORS: Record<string, string> = {
  gray: '#78909C', blue: '#3B82C4', teal: '#2F9E93', green: '#4A9D63',
  yellow: '#B8860B', orange: '#C4762F', red: '#C05252', purple: '#7F5BC0'
};

// Favoritos y colores son cosmetica local: no viajan al servidor y por eso no
// deben romper nada si la preferencia esta vacia o corrupta.

export function favoriteKey(type: FavoriteType, id: string): string {
  return `${type}:${id}`;
}

export function isFavorite(type: FavoriteType, id: string): boolean {
  return type === 'folder' && customization.favorites.some((item) => item && item.id === id);
}

function folderColor(id: string): string {
  const stored = customization.folderColors[id];
  return normalizeFolderColor((stored && LEGACY_FOLDER_COLORS[stored]) || stored);
}

export function applyFolderColor(node: HTMLElement, id: string): void {
  applyFolderColorStyles(node, folderColor(id));
}

async function saveCustomization(): Promise<SaveResult> {
  try {
    const response = await window.api.preferences.set(CUSTOMIZATION_KEY, customization);
    return !response || response.ok
      ? { ok: true }
      : { ok: false, error: response.error || 'No se pudo guardar la personalización.' };
  } catch (error) {
    return { ok: false, error: errorMessage(error, 'No se pudo guardar la personalización.') };
  }
}

export async function saveViewPrefs(): Promise<void> {
  try {
    await window.api.preferences.set(VIEW_KEY, viewPrefs);
  } catch {
    /* idem: la vista ya cambio en pantalla */
  }
}

/** Normaliza lo leido de la base: nunca confiar en la forma de lo guardado. */
function adoptCustomization(raw: unknown): void {
  setCustomization(normalizeCustomization(raw));
}

function adoptViewPrefs(raw: unknown): void {
  setViewPrefs(normalizeViewPreferences(raw));
}

export async function loadPreferences(): Promise<void> {
  const [custom, view] = await Promise.all([
    window.api.preferences.get(CUSTOMIZATION_KEY, { favorites: [], folderColors: {} }),
    window.api.preferences.get(VIEW_KEY, DEFAULT_VIEW)
  ]);
  const rawCustomization = custom && custom.data;
  adoptCustomization(rawCustomization);
  const storedFavorites = rawCustomization && typeof rawCustomization === 'object'
    && Array.isArray((rawCustomization as { favorites?: unknown[] }).favorites)
    ? (rawCustomization as { favorites: unknown[] }).favorites
    : [];
  if (storedFavorites.length !== customization.favorites.length) await saveCustomization();
  adoptViewPrefs(view && view.data);
  syncToolbarControls();
}

/**
 * Marca o desmarca un favorito. Se guarda el nombre y el proyecto junto al id
 * para que la seccion Favoritos se pueda dibujar sin volver a pedir el arbol
 * entero al servidor.
 */
export async function toggleFavorite(entry: Favorite): Promise<void> {
  const previous = customization.favorites;
  const exists = isFavorite(entry.type, entry.id);
  customization.favorites = exists
    ? customization.favorites.filter((item) => !(item.type === entry.type && item.id === entry.id))
    : [...customization.favorites, { ...entry }];
  const saved = await saveCustomization();
  if (!saved.ok) {
    customization.favorites = previous;
    reportError(saved.error);
    return;
  }
  renderTree();
  renderCurrentListing();
}

async function setFolderColor(id: string, color: string): Promise<void> {
  const previous = { ...customization.folderColors };
  const normalized = normalizeFolderColor(color);
  if (normalized === '#78909C') delete customization.folderColors[id];
  else customization.folderColors[id] = normalized;
  const saved = await saveCustomization();
  if (!saved.ok) {
    customization.folderColors = previous;
    reportError(saved.error);
    return;
  }
  renderTree();
  renderCurrentListing();
}

export async function editFolderStyle(item: { id: string; name: string }): Promise<void> {
  const color = await openFolderStyleDialog({ name: item.name, color: folderColor(item.id) });
  if (color) await setFolderColor(item.id, color);
}
