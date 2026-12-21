/**
 * Barra lateral: arbol de proyectos y carpetas.
 */

import type { FolderSummary, ProjectSummary } from '../../../../shared/contracts/index.js';
import { clear, el } from '../../../core/dom.js';
import { icon, type IconName } from '../../../core/icons.js';
import { SIDEBAR_LABELS, SIDEBAR_OVERLAY_QUERY, initialSidebarVisibility, persistsSidebarState, resolveSidebarControls } from '../sidebar-controls.js';
import type { Favorite } from '../uploads-model.js';
import { createFolderAt } from './actions.js';
import { expanded, folderTreeReads, folderTreeRevisions, folderTrees } from './cache.js';
import { sidebarNode, sidebarToggleBtn, treeNode, uploadHint } from './dom-refs.js';
import { enterProject, jumpToFolder } from './navigate.js';
import { applyFolderColor, favoriteKey, saveViewPrefs } from './preferences.js';
import { account, currentFolderId, customization, projectId, projects, view, viewPrefs } from './state.js';

// -------------------------------------------------------------------------
// Barra lateral: arbol de proyectos y carpetas
// -------------------------------------------------------------------------

/** Ancho a partir del cual la barra lateral deja de tapar el contenido. */
export function sidebarIsOverlay(): boolean {
  return window.matchMedia(SIDEBAR_OVERLAY_QUERY).matches;
}

/** La barra solo tiene sentido con sesion abierta y fuera del detalle. */
function sidebarIsAvailable(): boolean {
  return account.loggedIn && view !== 'asset';
}

/**
 * Punto unico donde se dibujan la barra y su control junto a la marca.
 *
 * Todo cambio de estado pasa por aca: si cada handler tocara `hidden` por su
 * cuenta, tarde o temprano quedarian los dos controles visibles a la vez o un
 * `aria-expanded` mintiendo. `resolveSidebarControls` decide, esto solo aplica.
 */
export function renderSidebarControls(visible: boolean): void {
  const state = resolveSidebarControls({ available: sidebarIsAvailable(), visible });

  sidebarNode.hidden = !state.sidebar;
  sidebarToggleBtn.hidden = !state.toggleButton;
  sidebarToggleBtn.setAttribute('aria-expanded', String(state.expanded));
  const label = state.expanded ? SIDEBAR_LABELS.close : SIDEBAR_LABELS.open;
  sidebarToggleBtn.title = label;
  sidebarToggleBtn.setAttribute('aria-label', label);
  sidebarToggleBtn.classList.toggle('is-expanded', state.expanded);
  sidebarToggleBtn.replaceChildren(icon(state.expanded ? 'panel-contract' : 'panel-expand'));

  if (!sidebarIsAvailable()) uploadHint.hidden = true;
}

/**
 * Abre o cierra la barra y conserva el foco en el mismo control.
 */
export function setSidebarVisible(visible: boolean, { moveFocus = false }: { moveFocus?: boolean } = {}): void {
  renderSidebarControls(visible);

  if (persistsSidebarState({ overlay: sidebarIsOverlay() }) && sidebarIsAvailable()) {
    viewPrefs.sidebarCollapsed = !visible;
    saveViewPrefs();
  }

  if (!moveFocus) return;
  if (!sidebarToggleBtn.hidden) sidebarToggleBtn.focus();
}

/** Cierra el cajon tras navegar, pero solo cuando tapa el contenido. */
export function closeSidebarIfOverlay(): void {
  if (!sidebarIsOverlay() || sidebarNode.hidden) return;
  renderSidebarControls(false);
}

/** Estado inicial de la barra segun el ancho: fija si entra, plegada si no. */
export function applySidebarVisibility(): void {
  if (!sidebarIsAvailable()) {
    renderSidebarControls(false);
    return;
  }
  renderSidebarControls(initialSidebarVisibility({
    overlay: sidebarIsOverlay(),
    collapsed: viewPrefs.sidebarCollapsed
  }));
}

/** Carga (una sola vez) el arbol de carpetas de un proyecto. */
export async function ensureFolderTree(id: string): Promise<FolderSummary[]> {
  const cached = folderTrees.get(id);
  if (cached) return cached;
  const revision = folderTreeRevisions.get(id) || 0;
  const pending = folderTreeReads.get(id);
  if (pending && pending.revision === revision) return pending.request;
  const request = window.api.freeframe.folderTree(id).then((response) => {
    const nodes = response && response.ok && Array.isArray(response.data) ? response.data : [];
    if ((folderTreeRevisions.get(id) || 0) === revision) folderTrees.set(id, nodes);
    return nodes;
  }).finally(() => {
    if (folderTreeReads.get(id)?.request === request) folderTreeReads.delete(id);
  });
  folderTreeReads.set(id, { revision, request });
  return request;
}

export type TreeRowOptions = {
  id: string;
  name: string;
  iconName: IconName;
  depth: number;
  hasChildren: boolean;
  isOpen: boolean;
  isCurrent: boolean;
  favorite: boolean;
  folderId: string | null;
  onToggle: () => void | Promise<void>;
  onOpen: () => void | Promise<void>;
  onCreateChild?: () => void | Promise<void>;
  dropProjectId?: string;
  dropFolderId?: string | null;
};

function treeRow({ id, name, iconName, depth, hasChildren, isOpen, isCurrent,
  favorite, folderId, onToggle, onOpen, onCreateChild, dropProjectId, dropFolderId }: TreeRowOptions): HTMLElement {
  const row = el('div', isCurrent ? 'tree-row is-current' : 'tree-row');
  row.style.setProperty('--tree-depth', String(depth));

  const twisty = el('button', hasChildren ? 'tree-twisty' : 'tree-twisty is-leaf');
  twisty.type = 'button';
  twisty.appendChild(icon('chevron-right'));
  if (hasChildren) {
    if (isOpen) twisty.classList.add('is-open');
    twisty.setAttribute('aria-label', isOpen ? `Plegar ${name}` : `Desplegar ${name}`);
    twisty.addEventListener('click', (event) => {
      event.stopPropagation();
      onToggle();
    });
  } else {
    twisty.tabIndex = -1;
    twisty.setAttribute('aria-hidden', 'true');
  }
  row.appendChild(twisty);

  const label = el('button', 'tree-label');
  label.type = 'button';
  label.title = name;
  if (folderId) applyFolderColor(label, folderId);
  const treeIcon = el('span', 'tree-icon');
  treeIcon.appendChild(icon(iconName, 'tree-svg'));
  label.append(treeIcon, el('span', 'tree-text', name));
  label.addEventListener('click', () => {
    if (hasChildren) void onToggle();
    void onOpen();
  });
  row.appendChild(label);

  if (favorite || onCreateChild) {
    const action = el('span', favorite ? 'tree-row-action is-favorite' : 'tree-row-action');
    if (favorite) {
      const star = el('span', 'tree-star');
      star.appendChild(icon('star', 'tree-star-icon'));
      star.setAttribute('aria-hidden', 'true');
      action.appendChild(star);
    }
    if (onCreateChild) {
      const create = el('button', 'tree-create-btn', '+');
      create.type = 'button';
      create.title = `Crear carpeta dentro de ${name}`;
      create.setAttribute('aria-label', create.title);
      create.addEventListener('click', (event) => {
        event.stopPropagation();
        void onCreateChild();
      });
      action.appendChild(create);
    }
    row.appendChild(action);
  }

  row.dataset.nodeId = id;
  if (dropProjectId) {
    row.classList.add('internal-drop-target');
    row.dataset.internalProjectId = dropProjectId;
    row.dataset.internalFolderId = dropFolderId || '';
    row.dataset.internalFolderName = name;
  }
  return row;
}

/** Dibuja las carpetas de un proyecto de forma recursiva. */
function renderTreeFolders(project: ProjectSummary, nodes: FolderSummary[], depth: number,
  ancestors: Array<{ id: string; name: string }>, container: HTMLElement): void {
  for (const node of nodes || []) {
    const path = [...ancestors, { id: node.id, name: node.name }];
    const children = Array.isArray(node.children) ? node.children : [];
    const key = favoriteKey('folder', node.id);
    const isOpen = expanded.has(key);

    container.appendChild(treeRow({
      id: node.id,
      name: node.name,
      iconName: 'folder',
      depth,
      hasChildren: children.length > 0,
      isOpen,
      isCurrent: view === 'folder' && projectId === project.id && currentFolderId === node.id,
      favorite: false,
      folderId: node.id,
      onToggle: () => {
        if (isOpen) expanded.delete(key); else expanded.add(key);
        renderTree();
      },
      onOpen: () => jumpToFolder(project, path),
      onCreateChild: () => createFolderAt(project.id, node.id, node.name),
      dropProjectId: project.id,
      dropFolderId: node.id
    }));

    if (isOpen && children.length) {
      const nested = el('div', 'tree-children');
      renderTreeFolders(project, children, depth + 1, path, nested);
      container.appendChild(nested);
    }
  }
}

/**
 * Los favoritos se guardan con su nombre, asi que la seccion se dibuja sin
 * pedir nada al servidor. Un favorito que ya no existe solo lleva a una
 * carpeta vacia: preferible a bloquear el dibujado esperando validarlos.
 */
function renderFavorites(container: HTMLElement): void {
  if (!customization.favorites.length) return;

  container.appendChild(el('p', 'tree-section-title', 'Favoritos'));

  for (const item of customization.favorites) {
    const owner = item.projectId;
    const nodes = owner ? folderTrees.get(owner) : undefined;
    const favoriteTreeKey = `favorite-tree:folder:${item.id}`;
    const isOpen = expanded.has(favoriteTreeKey);
    const favoriteFolder = findFolderNode(nodes, item.id);
    const children = favoriteFolder?.children;
    if (isOpen && owner && !nodes) void ensureFolderTree(owner).then(() => renderTree());
    container.appendChild(treeRow({
      id: item.id,
      name: item.name || item.id,
      iconName: 'folder',
      depth: 0,
      hasChildren: Boolean(owner) && (isOpen || !nodes || Boolean(children?.length)),
      isOpen,
      isCurrent: false,
      favorite: true,
      folderId: item.id,
      onToggle: async () => {
        if (!owner) return;
        if (isOpen) expanded.delete(favoriteTreeKey);
        else expanded.add(favoriteTreeKey);
        renderTree();
        if (!isOpen) await ensureFolderTree(owner);
        renderTree();
      },
      onOpen: () => openFavorite(item),
      ...(owner ? {
        onCreateChild: () => createFolderAt(owner, item.id, item.name || item.projectName || owner)
      } : {}),
      ...(owner ? { dropProjectId: owner } : {}),
      dropFolderId: item.id
    }));

    if (isOpen) {
      const nested = el('div', 'tree-children');
      if (!nodes) {
        nested.appendChild(el('p', 'tree-empty', 'Cargando…'));
      } else if (!children?.length) {
        nested.appendChild(el('p', 'tree-empty', 'Sin carpetas.'));
      } else {
        const project = {
          id: owner!,
          name: item.projectName || owner!
        };
        const ancestors = findFolderPath(nodes, item.id)?.map(({ id, name }) => ({ id, name })) || [];
        renderTreeFolders(project, children, 1, ancestors, nested);
      }
      container.appendChild(nested);
    }
  }
}

async function openFavorite(item: Favorite): Promise<void> {
  const owner = item.projectId;
  if (!owner) return;
  const project = { id: owner, name: item.projectName || owner };

  // Se reconstruye el camino desde el arbol para que las migas de pan
  // muestren donde esta la carpeta y no solo su nombre suelto.
  const nodes = await ensureFolderTree(owner);
  const path = findFolderPath(nodes, item.id) || [{ id: item.id, name: item.name }];
  await jumpToFolder(project, path);
}

/** Camino de nodos hasta una carpeta, o null si no esta en el arbol. */
export function findFolderPath(nodes: FolderSummary[] | undefined, targetId: string,
  ancestors: Array<{ id: string; name: string }> = []): Array<{ id: string; name: string }> | null {
  for (const node of nodes || []) {
    const path = [...ancestors, { id: node.id, name: node.name }];
    if (node.id === targetId) return path;
    const deeper = findFolderPath(node.children, targetId, path);
    if (deeper) return deeper;
  }
  return null;
}

function findFolderNode(nodes: FolderSummary[] | undefined, targetId: string): FolderSummary | null {
  for (const node of nodes || []) {
    if (node.id === targetId) return node;
    const deeper = findFolderNode(node.children, targetId);
    if (deeper) return deeper;
  }
  return null;
}

export function renderTree(): void {
  clear(treeNode);

  if (!account.loggedIn) {
    treeNode.appendChild(el('p', 'tree-empty', 'Conéctate para ver tus proyectos.'));
    return;
  }

  renderFavorites(treeNode);
  treeNode.appendChild(el('p', 'tree-section-title is-projects', 'Proyectos'));
  if (!projects.length) {
    treeNode.appendChild(el('p', 'tree-empty', 'Todavía no tienes proyectos.'));
    return;
  }

  for (const project of projects) {
    const key = favoriteKey('project', project.id);
    const isOpen = expanded.has(key);
    const nodes = folderTrees.get(project.id);
    const name = project.name || project.id;
    if (isOpen && !nodes) void ensureFolderTree(project.id).then(() => renderTree());

    treeNode.appendChild(treeRow({
      id: project.id,
      name,
      iconName: 'folder',
      depth: 0,
      // Hasta abrirlo no se sabe si tiene carpetas: se asume que si, porque
      // esconder el triangulo dejaria proyectos imposibles de desplegar.
      hasChildren: isOpen || !nodes || nodes.length > 0,
      isOpen,
      isCurrent: projectId === project.id && view !== 'root' && !currentFolderId,
      favorite: false,
      folderId: project.id,
      onToggle: async () => {
        if (isOpen) {
          expanded.delete(key);
          renderTree();
          return;
        }
        expanded.add(key);
        renderTree();
        await ensureFolderTree(project.id);
        renderTree();
      },
      onOpen: async () => {
        await enterProject(project);
        closeSidebarIfOverlay();
      },
      onCreateChild: () => createFolderAt(project.id, null, name),
      dropProjectId: project.id,
      dropFolderId: null
    }));

    if (isOpen) {
      const children = el('div', 'tree-children');
      if (!nodes || !nodes.length) {
        children.appendChild(el('p', 'tree-empty', nodes ? 'Sin carpetas.' : 'Cargando…'));
      } else {
        renderTreeFolders(project, nodes, 1, [], children);
      }
      treeNode.appendChild(children);
    }
  }
}

/** El arbol quedo viejo tras crear, mover, renombrar o borrar una carpeta. */
export function invalidateTree(id: string | null = projectId): void {
  if (!id) return;
  folderTrees.delete(id);
  folderTreeRevisions.set(id, (folderTreeRevisions.get(id) || 0) + 1);
}

export async function reloadProjectTree(id: string | null = projectId): Promise<void> {
  if (!id) return;
  invalidateTree(id);
  if (expanded.has(favoriteKey('project', id))) await ensureFolderTree(id);
  renderTree();
}
