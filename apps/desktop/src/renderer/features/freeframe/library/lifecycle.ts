/**
 * Ciclo de vida de la vista: carga, entrada y salida.
 */

import type { FreeFrameServer } from '../../../../shared/contracts/index.js';
import { closeFloatingMenu } from '../../../core/floating-menu.js';
import { closeAccountMenu, renderAccount, showLoginScreen } from './account.js';
import { report } from './actions.js';
import { setCounts } from './feedback.js';
import { loadAssetView } from './asset-detail.js';
import { renderBreadcrumbs } from './breadcrumbs.js';
import { ACCOUNT_TTL_MS, cachedRead, folderTreeReads, folderTreeRevisions, folderTrees, invalidateContent, pendingReads } from './cache.js';
import { barNode, folderMenuBtn, newFolderBtn, newProjectBtn, refreshBtn } from './dom-refs.js';
import { clearInternalDrag, hideOverlay, renderUploadHint } from './drag-drop.js';
import { restoreNavigation } from './navigation-store.js';
import { loadPreferences } from './preferences.js';
import { applySidebarVisibility, renderSidebarControls, renderTree } from './sidebar-tree.js';
import { account, accountCheckedAt, bumpLoadGeneration, currentAsset, currentFolderId, disposePlayer, loadGeneration, navigationRestored, projectId, projects, setAccount, setAccountCheckedAt, setCurrentListing, setDisposePlayer, setNavigationRestored, setProjects, setServer, view } from './state.js';
import { refreshStorage, resetStorage } from './storage-usage.js';
import { syncToolbarControls } from './toolbar.js';
import { setWebBaseUrl } from './urls.js';
import { loadTrashView } from './trash.js';
import { loadFolderView, loadProjectsView, showGrid } from './views.js';

export async function load({ force = false }: { force?: boolean } = {}): Promise<void> {
  const generation = bumpLoadGeneration();
  closeFloatingMenu();
  if (view !== 'asset') {
    disposePlayer?.();
    setDisposePlayer(null);
  }

  if (!account.loggedIn) {
    barNode.hidden = true;
    renderSidebarControls(false);
    setProjects([]);
    setCurrentListing(null);
    renderTree();
    showGrid();
    report('');
    setCounts(null);
    resetStorage();
    showLoginScreen(true);
    return;
  }

    barNode.hidden = false;
    // Apariencia y orden solo aplican a listas; el contador solo dentro de
    // proyectos y carpetas (las vistas lo vuelven a poner al pintar).
    syncToolbarControls();
    if (view === 'root' || view === 'asset') setCounts(null);
    // `applySidebarVisibility` ya contempla el detalle: ahi no aplica ninguno
    // de los dos controles.
    applySidebarVisibility();

    renderBreadcrumbs();
    renderUploadHint();

    // Las acciones de contenido solo tienen sentido dentro de un proyecto.
    const insideProject = Boolean(projectId) && view !== 'root';
    newProjectBtn.hidden = view !== 'root';
    newFolderBtn.hidden = !insideProject || view === 'trash' || view === 'asset';
    // Liberar espacio vive en la Papelera: es donde el usuario va cuando se
    // pregunta que esta ocupando sitio.
    folderMenuBtn.hidden = view !== 'folder' || !currentFolderId;
    refreshBtn.hidden = view === 'folder' && Boolean(currentFolderId);
    refreshBtn.textContent = '↻';
    refreshBtn.title = 'Actualizar';
    refreshBtn.setAttribute('aria-label', 'Actualizar');
    const staleAssetMenu = document.querySelector('#remote-asset-menu');
    if (staleAssetMenu) staleAssetMenu.remove();
    document.querySelector('#remote-version-menu')?.remove();

    // El arbol necesita la lista de proyectos aunque estemos dentro de uno.
    if (!projects.length && view !== 'root') {
      const response = await cachedRead('projects', () => window.api.freeframe.projects(), force);
      if (generation !== loadGeneration) return;
      if (response && response.ok) setProjects(response.data || []);
    }
    renderTree();
    void refreshStorage();

    if (view === 'trash') await loadTrashView(generation, force);
    else if (view === 'asset' && currentAsset) await loadAssetView(generation);
    else if (view === 'folder' && projectId) await loadFolderView(generation, force);
    else await loadProjectsView(generation, force);
}

function applyServer(value: FreeFrameServer | null): void {
  setServer(value);
  setWebBaseUrl(value ? value.webUrl : null);
}

/** Consulta el estado de la sesion guardada. Se llama al abrir la pestaña. */
async function refreshAccount(): Promise<void> {
  const previousUser = account.session && (account.session.userId || account.session.email);
  const response = await window.api.freeframe.status();

  if (!response || !response.ok) {
    const configured = await window.api.freeframe.server();
    applyServer(configured && configured.ok ? configured.data ?? null : null);
    setAccount({ loggedIn: false, canPersist: false, offline: false, session: null });
    invalidateContent();
    pendingReads.clear();
    setCurrentListing(null);
    renderAccount();
    return;
  }

  const status = response.data;
  if (!status) return;
  applyServer(status.server ?? null);
  setAccount({
    loggedIn: !!status.loggedIn,
    canPersist: !!status.canPersist,
    offline: !!status.offline,
    session: status.session || null
  });

  const nextUser = account.session && (account.session.userId || account.session.email);
  if (previousUser && nextUser && previousUser !== nextUser) {
    invalidateContent();
    folderTrees.clear();
    folderTreeRevisions.clear();
    folderTreeReads.clear();
    setCurrentListing(null);
  }

  renderAccount();
}

export async function onShow(): Promise<void> {
  resetTransientState();
  if (!navigationRestored) {
    restoreNavigation();
    setNavigationRestored(true);
  }
  // Es una lectura local de SQLite y mantiene la vista sincronizada si otra
  // pantalla cambio preferencias mientras la biblioteca estaba oculta.
  await loadPreferences();
  if (!accountCheckedAt || Date.now() - accountCheckedAt > ACCOUNT_TTL_MS) {
    await refreshAccount();
    setAccountCheckedAt(Date.now());
  }
  await load();
}

function resetTransientState(): void {
  hideOverlay();
  clearInternalDrag();
  closeAccountMenu();
  closeFloatingMenu();
  document.querySelectorAll('.entry-drop-active, .internal-drop-active')
    .forEach((node) => node.classList.remove('entry-drop-active', 'internal-drop-active'));
}

export function onHide(): void {
  resetTransientState();
}
