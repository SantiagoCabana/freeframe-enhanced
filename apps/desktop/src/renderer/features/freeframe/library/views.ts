/**
 * Vistas de rejilla: proyectos y contenido de carpeta.
 */

import type { ProjectSummary } from '../../../../shared/contracts/index.js';
import { clear, el, emptyState } from '../../../core/dom.js';
import { formatSize } from '../../../core/format.js';
import { assetActions, folderActions, projectActions } from './actions.js';
import { cachedRead, folderCacheKey, itemCountHints, pendingReads, viewCache } from './cache.js';
import { coverIdentity, stableCover } from './covers.js';
import { detailNode, gridNode } from './dom-refs.js';
import { internalDrag } from './drag-drop.js';
import { reportError, setCounts } from './feedback.js';
import { assetMeta, buildEntry } from './entries.js';
import { enterAsset, enterFolder, enterProject } from './navigate.js';
import { createRecentSection } from './recent.js';
import { renderTree } from './sidebar-tree.js';
import { currentFolderId, currentListing, loadGeneration, pendingScrollTop, pendingSelectedEntryId, projectId, projectName, projects, setCurrentListing, setPendingScrollTop, setPendingSelectedEntryId, setProjects, trail, view } from './state.js';
import { applyGridLayout, currentLayout, sortEntries } from './toolbar.js';
import { renderTrashView } from './trash.js';
import type { FolderViewData, TrashData } from './types.js';

/** "12 videos · 3.40 GB", como las tarjetas de proyecto de la web. */
function projectMeta(project: ProjectSummary): string {
  const videos = `${project.assetCount || 0} videos`;
  const size = formatSize(project.storageBytes);
  return size ? `${videos} · ${size}` : videos;
}

// -------------------------------------------------------------------------
// Vistas
// -------------------------------------------------------------------------

export function showGrid({ clearContent = false }: { clearContent?: boolean } = {}): void {
  detailNode.hidden = true;
  gridNode.hidden = false;
  clear(detailNode);
  if (clearContent) clear(gridNode);
  applyGridLayout();
  gridNode.classList.toggle('is-trash', view === 'trash');
}

export function replaceGrid(fragment: Node, isEmpty = false): void {
  gridNode.replaceChildren(fragment);
  gridNode.classList.toggle('is-empty', isEmpty);
  const scrollTop = pendingScrollTop;
  const selectedId = pendingSelectedEntryId;
  setPendingScrollTop(null);
  setPendingSelectedEntryId(null);
  if (scrollTop !== null || selectedId) {
    requestAnimationFrame(() => {
      if (scrollTop !== null) gridNode.scrollTop = scrollTop;
      if (!selectedId) return;
      const card = gridNode.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(selectedId)}"]`);
      card?.querySelector<HTMLElement>('.entry-info-open, .entry-open')?.focus({ preventScroll: true });
    });
  }
}

/**
 * Salida de emergencia del detalle: vuelve a la rejilla y garantiza que algo
 * quede a la vista. El detalle se vacia antes de pedir los datos, asi que si
 * esa peticion se abandona a medio camino la ventana se quedaba en blanco.
 */
export function fallbackToGrid(message: string): void {
  showGrid();
  if (!gridNode.childElementCount) replaceGrid(emptyState(message), true);
}

/**
 * Firma de un listado para saber si la respuesta fresca cambia algo. Las URLs
 * firmadas cambian en cada respuesta aunque la imagen sea la misma, asi que
 * se comparan sin la firma.
 */
function listingSignature(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    typeof item === 'string' && /^https?:\/\//.test(item) ? coverIdentity(item) : item);
}

const SKELETON_MAX = 12;

/**
 * Tarjetas provisionales mientras llega el contenido de una carpeta que aun no
 * se ha visto: la rejilla anterior no debe quedarse en pantalla bajo una miga
 * de pan que ya apunta a otro sitio.
 */
function renderSkeleton(expected: number | undefined): void {
  const count = Math.min(Math.max(expected ?? 6, 1), SKELETON_MAX);
  const fragment = document.createDocumentFragment();
  for (let index = 0; index < count; index++) {
    const card = el('article', 'entry entry-skeleton');
    card.setAttribute('aria-hidden', 'true');
    const info = el('div', 'entry-info');
    const body = el('span', 'entry-body');
    body.append(el('span', 'skeleton-line skeleton-title'), el('span', 'skeleton-line skeleton-meta'));
    info.appendChild(body);
    card.append(el('div', 'entry-cover skeleton-cover'), info);
    fragment.appendChild(card);
  }
  gridNode.setAttribute('aria-busy', 'true');
  replaceGrid(fragment);
  // El contador de la carpeta anterior ya no corresponde.
  setCounts(null);
}

type FolderRead = { folders: Awaited<ReturnType<typeof window.api.freeframe.folders>>; assets: Awaited<ReturnType<typeof window.api.freeframe.assets>> };

function readFolder(ownerId: string, parent: string): Promise<FolderRead> {
  return Promise.all([
    window.api.freeframe.folders(ownerId, parent),
    window.api.freeframe.assets(ownerId, parent)
  ]).then(([folders, assets]) => ({ folders, assets }));
}

const PREFETCH_DELAY_MS = 150;

/**
 * Pide el contenido de una carpeta cuando el puntero se detiene sobre ella,
 * para que al abrirla ya este en memoria.
 */
function prefetchOnHover(card: HTMLElement, ownerId: string, folderId: string | null): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  card.addEventListener('mouseenter', () => {
    timer = setTimeout(() => {
      const key = folderCacheKey(ownerId, folderId);
      if (viewCache.has(key) || pendingReads.has(key)) return;
      void cachedRead(key, () => readFolder(ownerId, folderId || 'root')).then((response) => {
        if (response.folders.ok && response.assets.ok && !viewCache.has(key)) {
          viewCache.set(key, { folders: response.folders.data || [], assets: response.assets.data || [] });
        }
      }).catch(() => {});
    }, PREFETCH_DELAY_MS);
  });
  card.addEventListener('mouseleave', () => {
    if (timer) clearTimeout(timer);
    timer = null;
  });
}

let recent: ReturnType<typeof createRecentSection> | null = null;

function renderProjectsView(data: ProjectSummary[]): void {
  showGrid();
  setProjects(data || []);
  setCurrentListing({ kind: 'projects' });
  renderTree();
  setCounts(null);

  // La barra de recientes se reutiliza mientras siga en pantalla: la raiz se
  // redibuja al llegar la lista fresca de proyectos y no debe perder lo cargado.
  const reuseRecent = Boolean(recent && recent.section.isConnected);
  if (!reuseRecent) recent = createRecentSection();
  const recentBar = recent!;
  const fragment = document.createDocumentFragment();
  fragment.appendChild(recentBar.section);

  if (!projects.length) {
    fragment.appendChild(emptyState('Todavía no tienes proyectos en FreeFrame.'));
    replaceGrid(fragment, true);
    if (!reuseRecent) recentBar.start();
    return;
  }

  const heading = el('h2', 'recent-projects-heading');
  const badge = el('span', 'count-badge', String(projects.length));
  badge.setAttribute('aria-label', `${projects.length} ${projects.length === 1 ? 'proyecto' : 'proyectos'}`);
  heading.append(el('span', null, 'Mis proyectos'), badge);
  fragment.appendChild(heading);

  for (const project of sortEntries(projects, 'project')) {
    if (typeof project.assetCount === 'number') itemCountHints.set(folderCacheKey(project.id, null), project.assetCount);
    const card = buildEntry({
      glyph: 'folder',
      folder: true,
      folderId: project.id,
      name: project.name || project.id,
      meta: projectMeta(project),
      onOpen: () => enterProject(project),
      dropTarget: {
        projectId: project.id,
        projectName: project.name || project.id,
        folderId: null
      },
      actions: projectActions(project)
    });
    prefetchOnHover(card, project.id, null);
    fragment.appendChild(card);
  }
  replaceGrid(fragment);
  if (!reuseRecent) recentBar.start();
}

export async function loadProjectsView(generation: number, force = false): Promise<void> {
  showGrid();
  const cached = viewCache.get('projects');
  const cachedProjects = Array.isArray(cached) ? cached as ProjectSummary[] : null;
  if (cachedProjects) renderProjectsView(cachedProjects);
  const response = await cachedRead('projects', () => window.api.freeframe.projects(), force);
  if (generation !== loadGeneration) return;
  if (!response || !response.ok) {
    reportError((response && response.error) || 'No se pudieron leer los proyectos.');
    if (!cachedProjects) replaceGrid(emptyState('No se pudieron leer los proyectos.'), true);
    return;
  }
  const data = response.data || [];
  viewCache.set('projects', data);
  // Si nada cambio, redibujar solo haria parpadear la rejilla y perder el scroll.
  if (cachedProjects && listingSignature(cachedProjects) === listingSignature(data)) {
    setProjects(data);
    return;
  }
  renderProjectsView(data);
}

function renderFolderView(data: FolderViewData): void {
  showGrid();
  const listingTrail = trail.slice();
  const allFolders = data.folders || [];
  const allAssets = (data.assets || []).filter((item) => item.asset_type === 'video');
  setCurrentListing({ kind: 'folder', key: folderCacheKey(), folders: allFolders, assets: allAssets });

  const { filter } = currentLayout();
  const folderList = filter === 'videos' ? [] : sortEntries(allFolders, 'folder');
  const assetList = filter === 'folders' ? [] : sortEntries(allAssets, 'asset');

  const counts = [
    `${allFolders.length} ${allFolders.length === 1 ? 'carpeta' : 'carpetas'}`,
    `${allAssets.length} ${allAssets.length === 1 ? 'video' : 'videos'}`
  ];
  if (filter !== 'all') counts.push('filtrado');
  setCounts(counts.join(' · '));

  if (!folderList.length && !assetList.length) {
    replaceGrid(emptyState(
      filter === 'all'
        ? 'Esta carpeta está vacía.'
        : 'Nada que mostrar con este filtro.'
    ), true);
    return;
  }

  const fragment = document.createDocumentFragment();

  for (const folder of folderList) {
    if (projectId) itemCountHints.set(folderCacheKey(projectId, folder.id), folder.item_count || 0);
    const card = buildEntry({
      glyph: 'folder',
      folder: true,
      folderId: folder.id,
      name: folder.name,
      meta: `${folder.item_count || 0} elementos`,
      onOpen: () => enterFolder(folder, listingTrail),
      dropTarget: {
        projectId: projectId || '',
        projectName,
        folderId: folder.id,
        folderName: folder.name
      },
      actions: folderActions(folder),
      internalDrag: projectId ? { type: 'folder', id: folder.id, projectId, name: folder.name } : null
    });
    if (projectId) prefetchOnHover(card, projectId, folder.id);
    fragment.appendChild(card);
  }

  for (const asset of assetList) {
    fragment.appendChild(buildEntry({
      glyph: 'video',
      name: asset.name,
      meta: assetMeta(asset),
      coverUrl: stableCover(asset.id, asset.thumbnail_url),
      onOpen: () => enterAsset(asset),
      actions: assetActions(asset),
      internalDrag: projectId ? { type: 'asset', id: asset.id, projectId, name: asset.name } : null
    }));
  }

  replaceGrid(fragment);
}

export function renderCurrentListing(): void {
  if (view === 'root' && currentListing && currentListing.kind === 'projects') {
    renderProjectsView(projects);
  } else if (view === 'folder' && currentListing && currentListing.kind === 'folder') {
    renderFolderView(currentListing);
  } else if (view === 'trash' && currentListing && currentListing.kind === 'trash') {
    const cached = viewCache.get('trash:global');
    if (cached && !Array.isArray(cached) && 'projects' in cached) renderTrashView(cached as TrashData);
  } else {
    applyGridLayout();
  }
}

export async function loadFolderView(generation: number, force = false): Promise<void> {
  showGrid();
  const key = folderCacheKey();
  const cached = viewCache.get(key);
  const cachedFolder = cached && !Array.isArray(cached) && 'folders' in cached && 'assets' in cached
    ? cached as FolderViewData
    : null;
  if (cachedFolder) renderFolderView(cachedFolder);
  else if (projectId) renderSkeleton(itemCountHints.get(key));
  if (!projectId) return;
  const ownerId = projectId;
  const parent = currentFolderId || 'root';
  let response: FolderRead;
  try {
    response = await cachedRead(key, () => readFolder(ownerId, parent), force);
  } finally {
    if (generation === loadGeneration) gridNode.removeAttribute('aria-busy');
  }
  if (generation !== loadGeneration) return;
  if (!response.folders.ok || !response.assets.ok) {
    reportError(response.folders.error || response.assets.error);
    if (!cachedFolder) replaceGrid(emptyState('No se pudo leer el contenido.'), true);
    return;
  }
  const data = { folders: response.folders.data || [], assets: response.assets.data || [] };
  viewCache.set(key, data);
  if (cachedFolder && listingSignature(cachedFolder) === listingSignature(data)) {
    // Mismo contenido: se conserva lo dibujado (portadas, scroll y foco).
    setCurrentListing({ kind: 'folder', key, folders: data.folders, assets: data.assets.filter((item) => item.asset_type === 'video') });
    return;
  }
  renderFolderView(data);
}
