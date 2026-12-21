/**
 * Vistas de rejilla: proyectos y contenido de carpeta.
 */

import type { ProjectSummary } from '../../../../shared/contracts/index.js';
import { clear, el, emptyState } from '../../../core/dom.js';
import { assetActions, folderActions, projectActions, report } from './actions.js';
import { cachedRead, folderCacheKey, viewCache } from './cache.js';
import { detailNode, gridNode } from './dom-refs.js';
import { internalDrag } from './drag-drop.js';
import { assetMeta, buildEntry } from './entries.js';
import { enterAsset, enterFolder, enterProject } from './navigate.js';
import { createRecentSection } from './recent.js';
import { renderTree } from './sidebar-tree.js';
import { currentFolderId, currentListing, loadGeneration, pendingScrollTop, pendingSelectedEntryId, projectId, projectName, projects, setCurrentListing, setPendingScrollTop, setPendingSelectedEntryId, setProjects, trail, view, viewPrefs } from './state.js';
import { sortEntries } from './toolbar.js';
import { renderTrashView } from './trash.js';
import type { FolderViewData, TrashData } from './types.js';

// -------------------------------------------------------------------------
// Vistas
// -------------------------------------------------------------------------

export function showGrid({ clearContent = false }: { clearContent?: boolean } = {}): void {
  detailNode.hidden = true;
  gridNode.hidden = false;
  clear(detailNode);
  if (clearContent) clear(gridNode);
  gridNode.classList.toggle('is-list', viewPrefs.mode === 'list');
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

let recent: ReturnType<typeof createRecentSection> | null = null;

function renderProjectsView(data: ProjectSummary[]): void {
  showGrid();
  setProjects(data || []);
  setCurrentListing({ kind: 'projects' });
  renderTree();
  report(`${projects.length} ${projects.length === 1 ? 'proyecto' : 'proyectos'}`);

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

  fragment.appendChild(el('h2', 'recent-projects-heading', 'Proyectos'));

  // En la raiz solo hay proyectos: el filtro "solo videos" no aplica y se
  // ignora en vez de dejar la pantalla vacia sin explicacion.
  for (const project of sortEntries(projects, 'project')) {
    fragment.appendChild(buildEntry({
      glyph: 'folder',
      folder: true,
      folderId: project.id,
      name: project.name || project.id,
      meta: `${project.assetCount || 0} videos`,
      onOpen: () => enterProject(project),
      dropTarget: {
        projectId: project.id,
        projectName: project.name || project.id,
        folderId: null
      },
      actions: projectActions(project)
    }));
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
    report((response && response.error) || 'No se pudieron leer los proyectos.');
    if (!cachedProjects) replaceGrid(emptyState('No se pudieron leer los proyectos.'), true);
    return;
  }
  const data = response.data || [];
  viewCache.set('projects', data);
  renderProjectsView(data);
}

function renderFolderView(data: FolderViewData): void {
  showGrid();
  const listingTrail = trail.slice();
  const allFolders = data.folders || [];
  const allAssets = (data.assets || []).filter((item) => item.asset_type === 'video');
  setCurrentListing({ kind: 'folder', key: folderCacheKey(), folders: allFolders, assets: allAssets });

  const folderList = viewPrefs.filter === 'videos' ? [] : sortEntries(allFolders, 'folder');
  const assetList = viewPrefs.filter === 'folders' ? [] : sortEntries(allAssets, 'asset');

  const counts = [
    `${allFolders.length} ${allFolders.length === 1 ? 'carpeta' : 'carpetas'}`,
    `${allAssets.length} ${allAssets.length === 1 ? 'video' : 'videos'}`
  ];
  if (viewPrefs.filter !== 'all') counts.push('filtrado');
  report(counts.join(' · '));

  if (!folderList.length && !assetList.length) {
    replaceGrid(emptyState(
      viewPrefs.filter === 'all'
        ? 'Esta carpeta está vacía.'
        : 'Nada que mostrar con este filtro.'
    ), true);
    return;
  }

  const fragment = document.createDocumentFragment();

  for (const folder of folderList) {
    fragment.appendChild(buildEntry({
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
    }));
  }

  for (const asset of assetList) {
    fragment.appendChild(buildEntry({
      glyph: 'video',
      name: asset.name,
      meta: assetMeta(asset),
      coverUrl: asset.thumbnail_url || null,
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
    gridNode.classList.toggle('is-list', viewPrefs.mode === 'list');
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
  if (!projectId) return;
  const ownerId = projectId;
  const parent = currentFolderId || 'root';
  const response = await cachedRead(key, async () => {
    const [folders, assets] = await Promise.all([
      window.api.freeframe.folders(ownerId, parent),
      window.api.freeframe.assets(ownerId, parent)
    ]);
    return { folders, assets };
  }, force);
  if (generation !== loadGeneration) return;
  if (!response.folders.ok || !response.assets.ok) {
    report(response.folders.error || response.assets.error);
    if (!cachedFolder) replaceGrid(emptyState('No se pudo leer el contenido.'), true);
    return;
  }
  const data = { folders: response.folders.data || [], assets: response.assets.data || [] };
  viewCache.set(key, data);
  renderFolderView(data);
}
