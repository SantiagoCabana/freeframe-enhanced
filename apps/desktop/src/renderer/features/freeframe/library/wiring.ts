/**
 * Cableado de eventos de la vista Biblioteca.
 */

import type { FolderSummary } from '../../../../shared/contracts/index.js';
import { openDropdown, registerDropdown } from '../../../core/dropdowns.js';
import { preflightFiles, preflightMessage } from '../../../core/file-preflight.js';
import { attachContextMenu, attachFloatingMenu, closeFloatingMenu, type FloatingMenuEntry } from '../../../core/floating-menu.js';
import { icon } from '../../../core/icons.js';
import { askText } from '../../../core/prompt-dialog.js';
import { enqueueFiles, onPublicationQueue } from '../../../core/publication-queue.js';
import { SIDEBAR_OVERLAY_QUERY } from '../sidebar-controls.js';
import type { ViewFilter, ViewSort } from '../uploads-model.js';
import { closeAccountMenu, doLogin, toggleLoginForm } from './account.js';
import { createFolderAt, favoriteAction, report, trashCurrentFolder } from './actions.js';
import { expanded, invalidateContent, invalidateProjectContent } from './cache.js';
import { refreshRecent } from './recent.js';
import { accountMenu, accountTrigger, filterSelect, folderMenuBtn, gridNode, loginCloseBtn, loginForm, loginModal, newFolderBtn, newProjectBtn, panelNode, refreshBtn, sidebarNewProjectBtn, sidebarNode, sidebarToggleBtn, sortSelect, uploadBtn, viewGridBtn, viewListBtn } from './dom-refs.js';
import { load } from './lifecycle.js';
import { enterProject, goRoot } from './navigate.js';
import { saveNavigation } from './navigation-store.js';
import { favoriteKey, saveViewPrefs } from './preferences.js';
import { applySidebarVisibility, ensureFolderTree, invalidateTree, reloadProjectTree, renderTree, setSidebarVisible, sidebarIsOverlay } from './sidebar-tree.js';
import { currentFolderId, projectId, projectName, projects, setCurrentAsset, setCurrentFolderId, setProjectId, setProjectName, setProjects, setTrail, setView, trail, view, viewPrefs } from './state.js';
import { syncToolbarControls } from './toolbar.js';
import { renderCurrentListing } from './views.js';

// -------------------------------------------------------------------------
// Eventos
// -------------------------------------------------------------------------

loginForm.addEventListener('submit', doLogin);
loginCloseBtn.addEventListener('click', () => toggleLoginForm(false));
loginModal.addEventListener('click', (event) => {
  if (event.target === loginModal) toggleLoginForm(false);
});
accountTrigger.addEventListener('click', (event) => {
  event.stopPropagation();
  const show = accountMenu.hidden;
  if (show) {
    openDropdown('account');
    accountMenu.hidden = false;
    accountTrigger.setAttribute('aria-expanded', 'true');
  } else closeAccountMenu();
});
registerDropdown('account', closeAccountMenu);
accountMenu.addEventListener('click', (event) => event.stopPropagation());
document.addEventListener('click', () => closeAccountMenu());
loginCloseBtn.replaceChildren(icon('close'));
sidebarNewProjectBtn.replaceChildren(icon('plus'));
refreshBtn.replaceChildren(icon('refresh'));
async function refreshCurrentView(): Promise<void> {
  invalidateContent();
  const openProjects = projects.filter((project) => expanded.has(favoriteKey('project', project.id)));
  for (const project of openProjects) invalidateTree(project.id);
  await Promise.all(openProjects.map((project) => ensureFolderTree(project.id)));
  renderTree();
  await load({ force: true });
  refreshRecent();
}
refreshBtn.addEventListener('click', refreshCurrentView);

sidebarToggleBtn.addEventListener('click', (event) => {
  const keyboardActivation = event.detail === 0;
  setSidebarVisible(sidebarToggleBtn.getAttribute('aria-expanded') !== 'true', { moveFocus: keyboardActivation });
  if (!keyboardActivation && sidebarToggleBtn.getAttribute('aria-expanded') === 'true') sidebarToggleBtn.blur();
});
// Escape cierra el cajon solo cuando tapa el contenido: en escritorio la barra
// es parte del layout y cerrarla con Escape seria un efecto sorpresa.
panelNode.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || sidebarNode.hidden || !sidebarIsOverlay()) return;
  if (!(event.target instanceof Node) || !sidebarNode.contains(event.target)) return;
  event.stopPropagation();
  setSidebarVisible(false, { moveFocus: true });
});

// Al cruzar el ancho de corte la barra cambia de fija a cajon: hay que
// recalcular si corresponde mostrarla.
window.matchMedia(SIDEBAR_OVERLAY_QUERY).addEventListener('change', applySidebarVisibility);

viewGridBtn.addEventListener('click', () => {
  if (viewPrefs.mode === 'grid') return;
  viewPrefs.mode = 'grid';
  syncToolbarControls();
  saveViewPrefs();
  renderCurrentListing();
});

viewListBtn.addEventListener('click', () => {
  if (viewPrefs.mode === 'list') return;
  viewPrefs.mode = 'list';
  syncToolbarControls();
  saveViewPrefs();
  renderCurrentListing();
});

filterSelect.addEventListener('change', () => {
  const next = filterSelect.value;
  if (!['all', 'folders', 'videos'].includes(next)) return;
  viewPrefs.filter = next as ViewFilter;
  saveViewPrefs();
  renderCurrentListing();
});

sortSelect.addEventListener('change', () => {
  const next = sortSelect.value;
  if (!['modified', 'name', 'recent'].includes(next)) return;
  viewPrefs.sort = next as ViewSort;
  saveViewPrefs();
  renderCurrentListing();
});

export async function createProject(): Promise<void> {
  const name = await askText({
    title: 'Nuevo proyecto',
    message: 'El proyecto aparecerá como una carpeta principal en tu biblioteca.',
    label: 'Nombre',
    placeholder: 'Clases Web',
    confirmLabel: 'Crear proyecto'
  });
  if (!name) return;
  const response = await window.api.freeframe.createProject(name, 'team');
  if (!response.ok) report(response.error);
  else {
    const created = response.data;
    if (!created) { report('FreeFrame no devolvió el proyecto creado.'); return; }
    setProjects([]);
    invalidateContent('projects');
    await enterProject({ ...created, role: created.role || 'owner' });
  }
}
newProjectBtn.addEventListener('click', createProject);
sidebarNewProjectBtn.addEventListener('click', createProject);

document.addEventListener('library:open-trash', async () => {
  setProjectId(null);
  setProjectName('');
  setCurrentFolderId(null);
  setCurrentAsset(null);
  setTrail([]);
  setView('trash');
  saveNavigation();
  await load();
});

document.addEventListener('library:go-home', async () => {
  closeFloatingMenu();
  goRoot();
  await load();
});

async function createFolderHere(): Promise<void> {
  if (!projectId) return;
  const step = trail[trail.length - 1];
  await createFolderAt(projectId, currentFolderId, step?.name || projectName);
}
newFolderBtn.addEventListener('click', createFolderHere);

async function uploadHere(): Promise<void> {
  if (!projectId) return;
  const ownerId = projectId;
  const ownerFolderId = currentFolderId;
  const paths = await window.api.files.pick();
  if (!paths.length) return;
  const checked = await preflightFiles(paths, { projectId: ownerId, folderId: ownerFolderId });
  if (!checked.accepted.length) { report(preflightMessage(checked)); return; }
  enqueueFiles(checked.accepted, { projectId: ownerId, folderId: ownerFolderId });
  if (checked.rejected.length) report(preflightMessage(checked));
}
uploadBtn.addEventListener('click', uploadHere);

folderMenuBtn.appendChild(icon('dots-vertical', 'menu-dots-icon'));
attachFloatingMenu(folderMenuBtn, () => {
  const step = trail[trail.length - 1];
  if (!projectId || !currentFolderId || !step || step.type !== 'folder') return [];
  const folder = { id: step.id, name: step.name } as FolderSummary;
  return [
    favoriteAction(folder, { projectId, projectName }),
    { label: 'Actualizar', icon: 'refresh', run: refreshCurrentView },
    { separator: true },
    { label: 'Eliminar carpeta', icon: 'trash', danger: true, run: () => trashCurrentFolder(folder) }
  ];
}, 'current-folder-actions');

attachContextMenu(gridNode, () => {
  const actions: FloatingMenuEntry[] = [];
  if (view === 'root') {
    actions.push(
      { label: 'Crear proyecto', run: createProject },
      { separator: true }
    );
  } else if (view === 'folder' && projectId) {
    actions.push(
      { label: 'Carpeta nueva', run: createFolderHere },
      { label: 'Subir', run: uploadHere },
      { separator: true }
    );
  }
  if (view !== 'asset') actions.push({ label: 'Actualizar', run: refreshCurrentView });
  return actions;
}, 'library-background-context');

const completedPublicationJobs = new Set<string>();

onPublicationQueue((jobs) => {
  let refreshCurrentProject = false;
  let finishedAny = false;
  for (const job of jobs) {
    if (job.phase !== 'done' || completedPublicationJobs.has(job.id)) continue;
    completedPublicationJobs.add(job.id);
    finishedAny = true;
    if (job.options.projectId !== projectId) continue;
    refreshCurrentProject = true;
  }
  // Una version nueva lista sube su video al principio de Recientes.
  if (finishedAny) refreshRecent();
  if (!refreshCurrentProject) return;
  invalidateProjectContent(projectId);
  void reloadProjectTree(projectId);
});
