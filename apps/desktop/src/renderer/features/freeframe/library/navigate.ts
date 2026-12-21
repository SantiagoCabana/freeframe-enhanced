/**
 * Navegacion entre biblioteca, proyecto, carpeta y video.
 */

import type { AssetSearchResult, AssetSummary, FolderSummary, ProjectSummary } from '../../../../shared/contracts/index.js';
import type { TrailStep } from '../uploads-model.js';
import { load } from './lifecycle.js';
import { saveNavigation } from './navigation-store.js';
import { closeSidebarIfOverlay, ensureFolderTree, findFolderPath } from './sidebar-tree.js';
import { account, currentAsset, currentFolderId, disposePlayer, projectId, projectName, setCurrentAsset, setCurrentFolderId, setDisposePlayer, setProjectId, setProjectName, setTrail, setView, trail, view } from './state.js';

// -------------------------------------------------------------------------
// Navegacion
// -------------------------------------------------------------------------

export function goRoot(): void {
  disposePlayer?.();
  setDisposePlayer(null);
  setView('root');
  setProjectId(null);
  setProjectName('');
  setCurrentFolderId(null);
  setCurrentAsset(null);
  setTrail([]);
  saveNavigation();
}

/** Recuerda el proyecto activo para que Historial lo ofrezca al publicar. */
async function rememberProject(id: string, name: string): Promise<void> {
  const response = await window.api.freeframe.selectProject({ projectId: id, projectName: name });
  if (response && response.ok && response.data) account.session = response.data;
}

export async function enterProject(project: ProjectSummary): Promise<void> {
  setProjectId(project.id);
  setProjectName(project.name || project.id);
  setCurrentFolderId(null);
  setCurrentAsset(null);
  setTrail([{ type: 'project', id: project.id, name: projectName }]);
  setView('folder');
  saveNavigation();
  await load();
  rememberProject(project.id, projectName).catch(() => {});
}

export function enterFolder(folder: FolderSummary, parentTrail: TrailStep[] = trail): void {
  setCurrentFolderId(folder.id);
  setCurrentAsset(null);
  setTrail([...parentTrail, { type: 'folder', id: folder.id, name: folder.name }]);
  setView('folder');
  saveNavigation();
  load();
}

export function enterAsset(asset: AssetSummary): void {
  setCurrentAsset(asset);
  setView('asset');
  trail.push({ type: 'asset', id: asset.id, name: asset.name });
  saveNavigation();
  load();
}

export async function openSearchResult(result: AssetSearchResult): Promise<void> {
  // El resultado de busqueda siempre trae proyecto, asi que se guardan aparte
  // para poder usarlos sin volver a comprobar que no son nulos.
  const ownerId = result.project_id;
  const ownerName = result.project_name || result.project_id;
  setProjectId(ownerId);
  setProjectName(ownerName);
  setCurrentFolderId(result.kind === 'project' ? null : result.folder_id || (result.kind === 'folder' ? result.id : null));
  setCurrentAsset(null);
  setTrail([{ type: 'project', id: ownerId, name: ownerName }]);
  if (currentFolderId) {
    const path = result.folder_path?.length ? result.folder_path : findFolderPath(await ensureFolderTree(ownerId), currentFolderId)
      || [{ id: currentFolderId, name: result.folder_name || 'Carpeta' }];
    trail.push(...path.map((node): TrailStep => ({ type: 'folder', id: node.id, name: node.name })));
  }
  if (result.kind === 'project') {
    setView('folder');
    await load();
    rememberProject(ownerId, ownerName).catch(() => {});
    return;
  }
  if (result.kind === 'folder') {
    setView('folder');
    await load();
    rememberProject(ownerId, ownerName).catch(() => {});
    return;
  }
  enterAsset({
    id: result.id,
    name: result.name,
    project_id: result.project_id,
    folder_id: result.folder_id || null,
    ...(result.status ? { status: result.status } : {}),
    ...(result.updated_at ? { updated_at: result.updated_at } : {})
  });
  rememberProject(ownerId, ownerName).catch(() => {});
}

export function locationTitle(): string {
  if (view === 'trash') return 'Papelera';
  if (view === 'asset') return currentAsset?.name || 'Video';
  const current = trail[trail.length - 1];
  return current?.name || 'Mi biblioteca';
}

/**
 * Salta directo a una carpeta desde el arbol lateral.
 *
 * `path` son los nodos desde la raiz del proyecto hasta el destino: hacen
 * falta para reconstruir las migas de pan, que si no quedarian mostrando un
 * camino que el usuario nunca recorrio.
 */
export async function jumpToFolder(project: ProjectSummary, path: Array<{ id: string; name: string }>): Promise<void> {
  const changedProject = projectId !== project.id;
  setProjectId(project.id);
  setProjectName(project.name || project.id);
  setCurrentAsset(null);
  setCurrentFolderId(path.length ? path[path.length - 1]!.id : null);
  setTrail([
    { type: 'project', id: project.id, name: projectName },
    ...path.map((node): TrailStep => ({ type: 'folder', id: node.id, name: node.name }))
  ]);
  setView('folder');
  saveNavigation();
  closeSidebarIfOverlay();
  load();
  if (changedProject) rememberProject(project.id, projectName).catch(() => {});
}

export function goToCrumb(index: number): void {
  if (index < 0) {
    goRoot();
  } else {
    setTrail(trail.slice(0, index + 1));
    const last = trail[trail.length - 1];
    if (!last) return goRoot();
    if (last.type === 'asset') {
      setView('asset');
    } else {
      setView('folder');
      setCurrentAsset(null);
      setCurrentFolderId(last.type === 'folder' ? last.id : null);
    }
  }
  saveNavigation();
  load();
}
