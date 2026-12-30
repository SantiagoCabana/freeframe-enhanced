/**
 * Arrastrar y soltar: archivos del sistema y entradas internas.
 */

import { el } from '../../../core/dom.js';
import { preflightFiles, preflightMessage } from '../../../core/file-preflight.js';
import { icon } from '../../../core/icons.js';
import { enqueueFiles } from '../../../core/publication-queue.js';
import { descendantFolderIds, report, reportError } from './actions.js';
import { expanded, folderTrees, invalidateProjectContent } from './cache.js';
import { dropOverlay, dropText, panelNode, uploadHint } from './dom-refs.js';
import { load } from './lifecycle.js';
import { favoriteKey } from './preferences.js';
import { ensureFolderTree, reloadProjectTree, renderTree } from './sidebar-tree.js';
import { account, currentFolderId, projectId, projectName, projects, trail, view } from './state.js';
import type { DropTarget, InternalDragEntry } from './types.js';

// -------------------------------------------------------------------------
// Soltar archivos sobre la biblioteca
// -------------------------------------------------------------------------

/**
 * Soltar archivos encima encola la publicacion en el destino sobre el que se
 * suelta. La vista no convierte ni sube por su cuenta: delega en la cola del
 * proceso principal, que es la unica que sabe convertir de a uno, reanudar
 * tras un cierre y reportar el progreso en el panel de actividad.
 */
const INTERNAL_DRAG_TYPE = 'application/x-freeframe-library-entry';
const DROPPABLE_EXTENSIONS = new Set(['mp4', 'mkv', 'avi', 'mov']);

// El navegador dispara `dragleave` al pasar de un hijo a otro. Contando las
// entradas y salidas el overlay no parpadea mientras se cruza la rejilla.
let dragDepth = 0;
export let internalDrag: InternalDragEntry | null = null;
let expandTimer: ReturnType<typeof setTimeout> | null = null;
let expandTargetKey = '';
let scrollFrame: number | null = null;
let internalDragGhost: HTMLElement | null = null;

function removeInternalDragGhost(): void {
  internalDragGhost?.remove();
  internalDragGhost = null;
}

export function setCompactDragImage(card: HTMLElement, entry: InternalDragEntry, transfer: DataTransfer): void {
  removeInternalDragGhost();
  const ghost = el('div', 'library-drag-ghost');
  ghost.setAttribute('aria-hidden', 'true');

  const preview = el('span', 'library-drag-ghost-preview');
  const sourceImage = card.querySelector<HTMLImageElement>('.entry-cover img');
  if (sourceImage) {
    const image = sourceImage.cloneNode(false) as HTMLImageElement;
    image.alt = '';
    image.draggable = false;
    preview.appendChild(image);
  } else {
    preview.appendChild(icon(entry.type === 'folder' ? 'folder' : 'video', 'library-drag-ghost-icon'));
  }
  ghost.append(preview, el('span', 'library-drag-ghost-name', entry.name));
  document.body.appendChild(ghost);
  internalDragGhost = ghost;
  transfer.setDragImage(ghost, 18, 18);

  requestAnimationFrame(() => {
    if (internalDragGhost === ghost) removeInternalDragGhost();
    else ghost.remove();
  });
}

export function clearInternalDrag(): void {
  internalDrag = null;
  removeInternalDragGhost();
  if (expandTimer) clearTimeout(expandTimer);
  expandTimer = null;
  expandTargetKey = '';
  if (scrollFrame !== null) cancelAnimationFrame(scrollFrame);
  scrollFrame = null;
  document.querySelectorAll('.internal-drop-active').forEach((node) => node.classList.remove('internal-drop-active'));
}

function internalTarget(event: DragEvent): { projectId: string; folderId: string | null; node: HTMLElement } | null {
  const target = event.target instanceof Element
    ? event.target.closest<HTMLElement>('.internal-drop-target, .entry-drop-target')
    : null;
  if (!target || !internalDrag) return null;
  const owner = target.dataset.internalProjectId || target.dataset.dropProjectId;
  const folder = target.dataset.internalFolderId ?? target.dataset.dropFolderId ?? null;
  if (!owner || owner !== internalDrag.projectId || internalDrag.id === folder) return null;
  const tree = folderTrees.get(owner) || [];
  if (internalDrag.type === 'folder' && descendantFolderIds(tree, internalDrag.id).includes(folder || '')) return null;
  return { projectId: owner, folderId: folder || null, node: target };
}

function autoScroll(event: DragEvent): void {
  const zone = event.target instanceof Element ? event.target.closest<HTMLElement>('.browser-grid, .library-tree') : null;
  if (!zone) return;
  const rect = zone.getBoundingClientRect();
  const edge = 48;
  const delta = event.clientY < rect.top + edge
    ? -Math.ceil((rect.top + edge - event.clientY) / 4)
    : event.clientY > rect.bottom - edge
      ? Math.ceil((event.clientY - (rect.bottom - edge)) / 4)
      : 0;
  if (!delta || scrollFrame !== null) return;
  const step = (): void => { zone.scrollTop += delta; scrollFrame = requestAnimationFrame(step); };
  scrollFrame = requestAnimationFrame(step);
}

function resetExpandTarget(): void {
  if (expandTimer) clearTimeout(expandTimer);
  expandTimer = null;
  expandTargetKey = '';
}

async function moveInternal(entry: InternalDragEntry, folderId: string | null): Promise<void> {
  const response = entry.type === 'folder'
    ? await window.api.freeframe.updateFolder(entry.id, { parent_id: folderId })
    : await window.api.freeframe.moveAsset(entry.id, folderId);
  if (!response.ok) { reportError(response.error); return; }
  invalidateProjectContent(entry.projectId);
  await reloadProjectTree(entry.projectId);
  await load({ force: true });
}

/** Solo interesan los arrastres que traen archivos del sistema. */
function dragHasFiles(event: DragEvent): boolean {
  const transfer = event.dataTransfer;
  if (!transfer) return false;
  const types = transfer.types;
  if (!types || Array.prototype.indexOf.call(types, 'Files') === -1) return false;
  return Array.from(transfer.items || []).some((item) => item.kind === 'file');
}

export function hideOverlay(): void {
  dragDepth = 0;
  dropOverlay.hidden = true;
  document.querySelectorAll('.entry-drop-active, .external-drop-active')
    .forEach((node) => node.classList.remove('entry-drop-active', 'external-drop-active'));
}

export function renderUploadHint(): void {
  const visible = account.loggedIn && (view === 'root' || (view === 'folder' && Boolean(projectId)));
  uploadHint.hidden = !visible;
  if (!visible) return;
  if (view === 'root') {
    uploadHint.replaceChildren(
      icon('cloud-upload', 'library-upload-hint-icon'),
      el('span', null, 'Arrastra y suelta videos directamente sobre un proyecto para subirlos.')
    );
    return;
  }
  const step = trail[trail.length - 1];
  const place = step && step.type === 'folder' ? step.name : projectName;
  uploadHint.replaceChildren(
    icon('cloud-upload', 'library-upload-hint-icon'),
    el('span', null, `Arrastra y suelta videos aquí para subirlos a “${place}”, o directamente sobre una carpeta.`)
  );
}

function dropTargetFromEvent(event: DragEvent): DropTarget | null {
  const eventElement = event.target instanceof Element ? event.target : null;
  const card = eventElement?.closest<HTMLElement>('.entry-drop-target') || null;
  if (card) {
    const targetProjectId = card.dataset.dropProjectId;
    const targetProjectName = card.dataset.dropProjectName;
    if (!targetProjectId || !targetProjectName) return null;
    const folderName = card.dataset.dropFolderName || targetProjectName;
    return {
      projectId: targetProjectId,
      projectName: targetProjectName,
      folderId: card.dataset.dropFolderId || null,
      folderName
    };
  }
  const tree = eventElement?.closest<HTMLElement>('.tree-row[data-internal-project-id]') || null;
  if (tree) {
    const targetProjectId = tree.dataset.internalProjectId;
    if (!targetProjectId) return null;
    const targetProject = projects.find((item) => item.id === targetProjectId);
    const targetProjectName = targetProject?.name
      || (targetProjectId === projectId ? projectName : targetProjectId);
    return {
      projectId: targetProjectId,
      projectName: targetProjectName,
      folderId: tree.dataset.internalFolderId || null,
      folderName: tree.dataset.internalFolderName || targetProjectName
    };
  }
  if (!projectId) return null;
  const step = trail[trail.length - 1];
  return {
    projectId,
    projectName,
    folderId: step && step.type === 'folder' ? step.id : currentFolderId,
    folderName: step && step.type === 'folder' ? step.name : projectName
  };
}

panelNode.addEventListener('dragenter', (event) => {
  if (!account.loggedIn || !dragHasFiles(event)) return;
  event.preventDefault();
  dragDepth += 1;
  // Sin proyecto abierto no hay destino: se avisa en vez de aceptar el drop
  // y dejar los archivos sin lugar donde ir.
  const target = dropTargetFromEvent(event);
  dropText.textContent = target
    ? `Suelta tus videos en “${target.folderName}” para publicarlos`
    : 'Abre un proyecto o suelta el video directamente sobre uno';
  dropOverlay.hidden = false;
});

panelNode.addEventListener('dragover', (event) => {
  if (!account.loggedIn || !dragHasFiles(event)) return;
  event.preventDefault();
  const target = dropTargetFromEvent(event);
  if (event.dataTransfer) event.dataTransfer.dropEffect = target ? 'copy' : 'none';
  dropText.textContent = target
    ? `Suelta tus videos en “${target.folderName}” para publicarlos`
    : 'Abre un proyecto o suelta el video directamente sobre uno';
  document.querySelectorAll('.entry-drop-active, .external-drop-active')
    .forEach((node) => node.classList.remove('entry-drop-active', 'external-drop-active'));
  const card = event.target instanceof Element
    ? event.target.closest<HTMLElement>('.entry-drop-target')
    : null;
  if (card) card.classList.add('entry-drop-active');
  const tree = event.target instanceof Element
    ? event.target.closest<HTMLElement>('.tree-row[data-internal-project-id]')
    : null;
  if (tree) tree.classList.add('external-drop-active');
});

panelNode.addEventListener('dragleave', (event) => {
  if (dropOverlay.hidden) return;
  event.preventDefault();
  dragDepth -= 1;
  if (dragDepth <= 0) hideOverlay();
});

panelNode.addEventListener('drop', (event) => {
  if (!account.loggedIn || !dragHasFiles(event)) return;
  event.preventDefault();
  hideOverlay();

  const target = dropTargetFromEvent(event);
  if (!target) {
    report('Abre un proyecto o suelta el video directamente sobre uno.');
    return;
  }

  // `pathsFromDrop` es sincrono a proposito: hay que leerlo en este mismo
  // turno, antes de que el navegador libere el `dataTransfer`.
  if (!event.dataTransfer) return;
  const paths = window.api.files.pathsFromDrop(event.dataTransfer.files);
  if (!paths.length) {
    report('No se reconoció ningún archivo en lo que soltaste.');
    return;
  }

  void publishDropped(paths, target.projectId, target.folderId);
});

/**
 * Valida lo soltado y lo manda a la cola global.
 *
 * El filtro por extension va antes del preflight para poder dar un mensaje
 * util cuando alguien arrastra una carpeta entera y dentro viene de todo.
 */
async function publishDropped(paths: string[], ownerId: string, ownerFolderId: string | null): Promise<void> {
  const videos = paths.filter((filePath) => {
    const extension = String(filePath).split('.').pop()?.toLowerCase() || '';
    return DROPPABLE_EXTENSIONS.has(extension);
  });
  if (!videos.length) {
    report('Suelta archivos MP4, MKV, AVI o MOV.');
    return;
  }

  const checked = await preflightFiles(videos, { projectId: ownerId, folderId: ownerFolderId });
  if (!checked.accepted.length) {
    report(preflightMessage(checked));
    return;
  }

  enqueueFiles(checked.accepted, { projectId: ownerId, folderId: ownerFolderId });
  report(checked.rejected.length
    ? preflightMessage(checked)
    : `${checked.accepted.length} ${checked.accepted.length === 1 ? 'video agregado' : 'videos agregados'} a la cola.`);
}

// Si el arrastre termina fuera de la ventana no llega ningun `drop` y el
// overlay quedaria pegado en pantalla.
window.addEventListener('dragend', hideOverlay);
window.addEventListener('blur', hideOverlay);
panelNode.addEventListener('dragstart', (event) => {
  const card = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-internal-drag]') : null;
  if (card?.dataset.internalDrag && event.dataTransfer) {
    try {
      internalDrag = JSON.parse(card.dataset.internalDrag) as InternalDragEntry;
      event.dataTransfer.setData(INTERNAL_DRAG_TYPE, card.dataset.internalDrag);
      event.dataTransfer.effectAllowed = 'move';
      setCompactDragImage(card, internalDrag, event.dataTransfer);
      hideOverlay();
      return;
    } catch { clearInternalDrag(); }
  }
  if (event.target instanceof Element && event.target.closest('.entry, .detail-view')) event.preventDefault();
});

panelNode.addEventListener('dragover', (event) => {
  if (!internalDrag) return;
  event.preventDefault();
  if (scrollFrame !== null) { cancelAnimationFrame(scrollFrame); scrollFrame = null; }
  autoScroll(event);
  const target = internalTarget(event);
  document.querySelectorAll('.internal-drop-active').forEach((node) => node.classList.remove('internal-drop-active'));
  if (event.dataTransfer) event.dataTransfer.dropEffect = target ? 'move' : 'none';
  if (!target) { resetExpandTarget(); return; }
  target.node.classList.add('internal-drop-active');
  if (target.node.classList.contains('tree-row') && !target.node.nextElementSibling?.classList.contains('tree-children')) {
    const key = favoriteKey(target.folderId ? 'folder' : 'project', target.folderId || target.projectId);
    if (expandTargetKey === key) return;
    if (expandTimer) clearTimeout(expandTimer);
    expandTargetKey = key;
    expandTimer = setTimeout(() => {
      expanded.add(key); void ensureFolderTree(target.projectId).then(renderTree);
      expandTimer = null;
      expandTargetKey = '';
    }, 650);
  } else resetExpandTarget();
});

panelNode.addEventListener('drop', (event) => {
  if (!internalDrag) return;
  event.preventDefault(); event.stopImmediatePropagation();
  const entry = internalDrag;
  const target = internalTarget(event);
  clearInternalDrag();
  if (target) void moveInternal(entry, target.folderId);
});

window.addEventListener('dragend', clearInternalDrag);
window.addEventListener('blur', clearInternalDrag);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && internalDrag) clearInternalDrag();
});
