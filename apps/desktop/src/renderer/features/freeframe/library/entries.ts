/**
 * Tarjetas de proyecto, carpeta y video.
 */

import type { AssetSummary } from '../../../../shared/contracts/index.js';
import { el } from '../../../core/dom.js';
import { attachContextMenu, attachFloatingMenu } from '../../../core/floating-menu.js';
import { icon, type IconName } from '../../../core/icons.js';
import { internalDrag } from './drag-drop.js';
import { applyFolderColor } from './preferences.js';
import { menuSeq, setMenuSeq } from './state.js';
import type { DropTarget, InternalDragEntry, MenuEntry } from './types.js';

// -------------------------------------------------------------------------
// Tarjetas
// -------------------------------------------------------------------------


/**
 * Construye el menu de tres puntos en una capa global para que ninguna tarjeta
 * ni contenedor con scroll pueda recortarlo.
 *
 * `actions` admite separadores y acciones con icono monocromático.
 */
/**
 * Tarjeta de la rejilla. `actions` es la lista del menu de tres puntos;
 * si viene vacia el boton no se dibuja.
 */
export type EntryOptions = {
  glyph: IconName;
  name: string;
  meta?: string;
  coverUrl?: string | null;
  folder?: boolean;
  folderId?: string | null;
  onOpen: () => void | Promise<void>;
  actions?: MenuEntry[];
  dropTarget?: DropTarget | null;
  internalDrag?: InternalDragEntry | null;
};

export function buildEntry({ glyph, name, meta, coverUrl, folder = false, folderId = null,
  onOpen, actions = [], dropTarget = null, internalDrag = null }: EntryOptions): HTMLElement {
  const card = el('article', folder ? 'entry entry-folder' : 'entry entry-video');
  const entryId = internalDrag?.id || folderId;
  if (entryId) card.dataset.entryId = entryId;
  if (folder && folderId) applyFolderColor(card, folderId);
  if (dropTarget) {
    card.classList.add('entry-drop-target');
    card.dataset.dropProjectId = dropTarget.projectId;
    card.dataset.dropProjectName = dropTarget.projectName;
    card.dataset.dropFolderId = dropTarget.folderId || '';
    card.dataset.dropFolderName = dropTarget.folderName || '';
  }
  if (internalDrag) {
    card.draggable = true;
    card.dataset.internalDrag = JSON.stringify(internalDrag);
  }

  const coverOpen = el('button', 'entry-open');
  coverOpen.type = 'button';
  coverOpen.title = name;

  const cover = el('div', 'entry-cover');
  if (coverUrl) {
    const image = document.createElement('img');
    image.src = coverUrl;
    image.alt = `Portada de ${name}`;
    image.draggable = false;
    // Las URLs de portada estan firmadas y vencen: si falla, cae al icono.
    image.addEventListener('error', () => {
      image.remove();
      const fallback = el('span', 'entry-glyph');
      fallback.appendChild(icon(glyph, 'entry-glyph-icon'));
      cover.appendChild(fallback);
    });
    cover.appendChild(image);
  } else {
    const fallback = el('span', 'entry-glyph');
    fallback.appendChild(icon(glyph, 'entry-glyph-icon'));
    cover.appendChild(fallback);
  }

  const info = el('div', 'entry-info');
  const infoOpen = el('button', 'entry-info-open');
  infoOpen.type = 'button';
  infoOpen.title = name;
  const body = el('span', 'entry-body');
  const titleRow = el('span', 'entry-title-row');
  titleRow.appendChild(el('span', 'entry-name', name));
  body.appendChild(titleRow);
  body.appendChild(el('span', 'entry-meta', meta || ''));

  coverOpen.appendChild(cover);
  infoOpen.appendChild(body);
  coverOpen.addEventListener('click', onOpen);
  infoOpen.addEventListener('click', onOpen);
  info.appendChild(infoOpen);
  card.append(coverOpen, info);

  if (actions.length) {
    setMenuSeq(menuSeq + 1);
    const ownerKey = `entry-${menuSeq}`;
    const menuBtn = el('button', 'entry-menu-btn');
    menuBtn.appendChild(icon('dots-vertical', 'menu-dots-icon'));
    menuBtn.type = 'button';
    menuBtn.title = 'Más opciones';
    menuBtn.setAttribute('aria-label', `Opciones de ${name}`);
    attachFloatingMenu(menuBtn, actions, ownerKey);
    info.appendChild(menuBtn);
    attachContextMenu(card, () => actions, `${ownerKey}-context`);
  }

  return card;
}

export function assetMeta(asset: AssetSummary): string {
  if (!asset.created_at) return '';
  const normalized = typeof asset.created_at === 'string' && asset.created_at.includes(' ')
    ? `${asset.created_at.replace(' ', 'T')}Z`
    : asset.created_at;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return '';
  const day = date.toLocaleDateString(undefined, {
    day: '2-digit', month: '2-digit', year: 'numeric'
  });
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return `Subido el ${day} · ${time}`;
}
