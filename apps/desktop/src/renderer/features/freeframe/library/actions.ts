/**
 * Acciones sobre proyectos, carpetas y videos.
 */

import type { AssetSummary, FolderSummary, ProjectSummary, ShareTargetType } from '../../../../shared/contracts/index.js';
import { icon } from '../../../core/icons.js';
import { askChoice, askText, confirmDialog } from '../../../core/prompt-dialog.js';
import { enqueueFile, enqueueVideo, type PublicationTicket } from '../../../core/publication-queue.js';
import { findPublishedFile, fingerprintFile, rememberPublishedFile } from '../../../core/published-fingerprints.js';
import { openLocationPicker } from '../location-picker.js';
import { openProjectSettings } from '../project-settings-dialog.js';
import { openShareDialog } from '../share-dialog.js';
import type { Favorite } from '../uploads-model.js';
import { folderTrees, invalidateContent, invalidateProjectContent } from './cache.js';
import { downloadAsset } from './download-asset.js';
import { report, reportError } from './feedback.js';
import { load } from './lifecycle.js';
import { enterAsset, goRoot, goToCrumb, jumpToFolder } from './navigate.js';
import { editFolderStyle, isFavorite, toggleFavorite } from './preferences.js';
import { ensureFolderTree, findFolderPath, reloadProjectTree } from './sidebar-tree.js';
import { currentAsset, currentFolderId, projectId, projectName, projects, setProjectName, setProjects, trail, view } from './state.js';
import type { MenuAction, MenuEntry } from './types.js';
import { assetWebUrl } from './urls.js';

// -------------------------------------------------------------------------
// Acciones sobre carpetas y videos
// -------------------------------------------------------------------------

export { report, reportError } from './feedback.js';

export function descendantFolderIds(nodes: FolderSummary[], targetId: string): string[] {
  const target = findFolderPath(nodes, targetId);
  if (!target) return [targetId];
  const find = (items: FolderSummary[], id: string): FolderSummary | null => {
    for (const item of items) {
      if (item.id === id) return item;
      const nested = find(item.children || [], id);
      if (nested) return nested;
    }
    return null;
  };
  const node = find(nodes, targetId);
  const ids = [targetId];
  const collect = (items: FolderSummary[]): void => {
    for (const item of items) { ids.push(item.id); collect(item.children || []); }
  };
  collect(node?.children || []);
  return ids;
}

/**
 * Pide una carpeta destino. Devuelve el id, `null` para la raiz del proyecto,
 * o `undefined` si se cancela (distinto de null a proposito).
 */
async function chooseDestination(excludeId: string | null = null): Promise<string | null | undefined> {
  if (!projectId) return undefined;
  const tree = await ensureFolderTree(projectId);
  const selected = await openLocationPicker({
    fixedProject: { id: projectId, name: projectName },
    excludedFolderIds: excludeId ? descendantFolderIds(tree, excludeId) : [],
    title: 'Mover a…', confirmLabel: 'Mover aquí',
    allowCreateProject: false, allowCreateFolder: false
  });
  return selected ? selected.folderId : undefined;
}

async function renameFolder(folder: FolderSummary): Promise<void> {
  const name = await askText({
    title: 'Renombrar carpeta',
    label: 'Nombre',
    value: folder.name,
    confirmLabel: 'Guardar'
  });
  if (!name) return;
  const response = await window.api.freeframe.updateFolder(folder.id, { name });
  if (!response.ok) { reportError(response.error); return; }
  invalidateProjectContent();
  await reloadProjectTree();
  await load();
}

async function moveFolder(folder: FolderSummary): Promise<void> {
  const parentId = await chooseDestination(folder.id);
  if (parentId === undefined) return;
  const response = await window.api.freeframe.updateFolder(folder.id, { parent_id: parentId });
  if (!response.ok) { reportError(response.error); return; }
  invalidateProjectContent();
  await reloadProjectTree();
  await load();
}

async function trashFolder(folder: FolderSummary): Promise<void> {
  const ok = await confirmDialog({
    title: `¿Mover "${folder.name}" a la papelera?`,
    message: 'La carpeta y todo su contenido se moverán a la papelera. Podrás restaurarlos después.',
    confirmLabel: 'Mover a la papelera',
    danger: true
  });
  if (!ok) return;
  const response = await window.api.freeframe.deleteFolder(folder.id);
  if (!response.ok) { reportError(response.error); return; }
  invalidateProjectContent();
  await reloadProjectTree();
  await load();
}

export async function trashCurrentFolder(folder: FolderSummary): Promise<void> {
  const ok = await confirmDialog({
    title: `¿Mover "${folder.name}" a la papelera?`,
    message: 'La carpeta y todo su contenido se moverán a la papelera. Podrás restaurarlos después.',
    confirmLabel: 'Mover a la papelera',
    danger: true
  });
  if (!ok) return;
  const response = await window.api.freeframe.deleteFolder(folder.id);
  if (!response.ok) { reportError(response.error); return; }
  invalidateProjectContent();
  await reloadProjectTree();
  goToCrumb(Math.max(-1, trail.length - 2));
}

async function renameAsset(asset: AssetSummary): Promise<void> {
  const name = await askText({
    title: 'Renombrar video',
    label: 'Nombre en FreeFrame',
    value: asset.name,
    confirmLabel: 'Guardar'
  });
  if (!name) return;
  const response = await window.api.freeframe.updateAsset(asset.id, { name });
  if (!response.ok) { reportError(response.error); return; }
  if (currentAsset && currentAsset.id === asset.id) {
    currentAsset.name = name;
    const step = trail[trail.length - 1];
    if (step && step.type === 'asset') step.name = name;
  }
  invalidateProjectContent();
  invalidateContent(`asset:${asset.id}`);
  await reloadProjectTree();
  load();
}

export async function moveAsset(asset: AssetSummary): Promise<void> {
  const folderId = await chooseDestination();
  if (folderId === undefined) return;
  const response = await window.api.freeframe.moveAsset(asset.id, folderId);
  if (!response.ok) { reportError(response.error); return; }
  invalidateProjectContent();
  invalidateContent(`asset:${asset.id}`);
  await reloadProjectTree();
  // Si estabamos viendo el detalle, el video ya no vive en esta carpeta.
  if (view === 'asset') goToCrumb(trail.length - 2);
  else load();
}

async function trashAsset(asset: AssetSummary): Promise<void> {
  const ok = await confirmDialog({
    title: `¿Mover "${asset.name}" a la papelera?`,
    message: 'Podrás restaurarlo desde la papelera del proyecto.',
    confirmLabel: 'Mover a la papelera',
    danger: true
  });
  if (!ok) return;
  const response = await window.api.freeframe.deleteAsset(asset.id);
  if (!response.ok) { reportError(response.error); return; }
  invalidateProjectContent();
  invalidateContent(`asset:${asset.id}`);
  await reloadProjectTree();
  if (view === 'asset') goToCrumb(trail.length - 2);
  else load();
}

export async function createFolderAt(ownerId: string, parentId: string | null, parentName: string): Promise<void> {
  const name = await askText({
    title: 'Nueva carpeta',
    message: `Se creará dentro de “${parentName}”.`,
    label: 'Nombre',
    placeholder: 'Clases de septiembre',
    confirmLabel: 'Crear'
  });
  if (!name) return;
  const response = await window.api.freeframe.createFolder(ownerId, name, parentId);
  if (!response.ok) { reportError(response.error); return; }
  const created = response.data;
  if (!created) { reportError('FreeFrame no devolvió la carpeta creada.'); return; }
  invalidateProjectContent(ownerId);
  await reloadProjectTree(ownerId);
  const owner = projects.find((project) => project.id === ownerId)
    || { id: ownerId, name: projectId === ownerId ? projectName : ownerId };
  const nodes = await ensureFolderTree(ownerId);
  const path = findFolderPath(nodes, created.id)
    || [...(parentId ? findFolderPath(nodes, parentId) || [] : []), { id: created.id, name: created.name || name }];
  await jumpToFolder(owner, path);
}

export async function newVersion(asset: AssetSummary): Promise<void> {
  const response = await window.api.library.list({ limit: 200 });
  const history = response && response.ok ? (response.data || []) : [];
  const choices = history
    .filter((video) => {
      const uploadStatus = video.uploadStatus || 'not_uploaded';
      return video.status === 'done' && (uploadStatus === 'not_uploaded' || uploadStatus === 'error');
    });

  const selected = await askChoice({
    title: 'Nueva versión',
    message: `Elige una conversión sin publicar o un archivo para convertirlo y subirlo a "${asset.name}".`,
    options: [
      { label: 'Elegir un archivo local…', value: '__local_file__' },
      ...(choices.length ? [{ separator: true }, { heading: 'Conversiones sin publicar' }] : []),
      ...choices.map((video) => ({ label: video.title || video.slug, value: video.id }))
    ]
  });
  if (selected === null) return;

  let ticket: PublicationTicket;
  let localHash: string | null = null;
  if (selected === '__local_file__') {
    const filePath = await window.api.files.pickVideo();
    if (!filePath) return;
    const filename = filePath.split(/[\\/]/).pop() || 'video';
    report(`Verificando ${filename}…`);
    localHash = await fingerprintFile(filePath);
    const published = await findPublishedFile(localHash) || history.find((video) => (
      video.sourcePath === filePath && video.uploadStatus === 'done'
    ));
    if (published) {
      const proceed = await confirmDialog({
        title: 'Este archivo ya fue publicado',
        message: `Se publicó anteriormente como “${'name' in published ? published.name : published.title}”. Si continúas, se agregará nuevamente como una versión de “${asset.name}”.`,
        confirmLabel: 'Usar como nueva versión'
      });
      if (!proceed) return;
    }
    if (!projectId) return;
    ticket = enqueueFile(filePath, filename, {
      projectId,
      folderId: currentFolderId,
      title: asset.name,
      assetId: asset.id
    });
  } else {
    const selectedId = Number(selected);
    if (!Number.isInteger(selectedId) || !choices.some((item) => item.id === selectedId)) return;
    if (!projectId) return;
    ticket = enqueueVideo(selectedId, asset.name, {
      projectId,
      folderId: currentFolderId,
      title: asset.name,
      assetId: asset.id
    });
  }

  if (!projectId) return;
  report(`Nueva versión de “${asset.name}” añadida a la cola.`);
  const result = await ticket.done;
  // La cola de subidas ya registra el fallo en la actividad.
  if (result.job.phase === 'done') report('Nueva versión publicada.');
  else reportError(result.job.error || 'No se pudo subir.', { log: false });
  if (result.job.phase === 'done') {
    if (localHash) {
      await rememberPublishedFile(localHash, { assetId: asset.id, projectId, name: asset.name });
    }
    invalidateProjectContent();
    invalidateContent(`asset:${asset.id}`);
    load({ force: true });
  }
}

export function createShare(targetType: ShareTargetType, targetId: string, defaultTitle: string,
  onCreated?: () => void | Promise<void>): void {
  openShareDialog({
    targetName: defaultTitle,
    submit: async (options) => {
      const response = await window.api.freeframe.createShare(targetType, targetId, options);
      if (response.ok) report('Enlace creado.');
      else reportError(response.error);
      if (response.ok && targetType === 'asset') {
        await window.api.preferences.set(`freeframe.shareSuppressed:${targetId}`, false);
      }
      if (response.ok && typeof onCreated === 'function') await onCreated();
      return response;
    }
  });
}

/** Solo las carpetas pueden vivir en Favoritos. */
export function favoriteAction(item: { id: string; name: string }, extra: Pick<Favorite, 'projectId'> & Partial<Favorite>): MenuAction {
  const marked = isFavorite('folder', item.id);
  return {
    label: marked ? 'Quitar de favoritos' : 'Agregar a favoritos',
    icon: 'star',
    run: () => toggleFavorite({ type: 'folder', id: item.id, name: item.name, ...extra })
  };
}

export function assetActions(asset: AssetSummary, { includeOpen = true }: { includeOpen?: boolean } = {}): MenuEntry[] {
  const url = assetWebUrl(asset);
  const actions: MenuEntry[] = [];
  if (includeOpen && url) {
    actions.push({ label: 'Abrir en FreeFrame', icon: 'eye', run: () => window.api.freeframe.openRemote(url) });
  }
  actions.push(
    { label: 'Renombrar', icon: 'edit', run: () => renameAsset(asset) },
    { label: 'Mover', icon: 'move', run: () => moveAsset(asset) },
    { label: 'Nueva versión', icon: 'upload', run: () => newVersion(asset) },
    { label: 'Descargar', icon: 'download', run: () => downloadAsset(asset) },
    { label: 'Administrar enlace', icon: 'link', run: () => enterAsset(asset) },
    { separator: true },
    { label: 'Mover a la papelera', icon: 'trash', danger: true, run: () => trashAsset(asset) }
  );
  return actions;
}

export function folderActions(folder: FolderSummary): MenuEntry[] {
  const ownerId = projectId || folder.project_id;
  return [
    ...(ownerId ? [favoriteAction(folder, { projectId: ownerId, projectName })] : []),
    { label: 'Renombrar', icon: 'edit', run: () => renameFolder(folder) },
    { label: 'Mover', icon: 'move', run: () => moveFolder(folder) },
    { label: 'Compartir', icon: 'link', run: () => createShare('folder', folder.id, folder.name) },
    { label: 'Estilo de carpeta', icon: 'palette', run: () => editFolderStyle(folder) },
    { separator: true },
    { label: 'Mover a la papelera', icon: 'trash', danger: true, run: () => trashFolder(folder) }
  ];
}

// Eliminar el proyecto vive dentro de su configuracion: un clic suelto en el
// menu ya no basta para mandar a la papelera un proyecto entero.
export function projectActions(project: ProjectSummary): MenuEntry[] {
  return [
    { label: 'Compartir proyecto', icon: 'link', run: () => createShare('project', project.id, project.name) },
    { label: 'Estilo de carpeta', icon: 'palette', run: () => editFolderStyle(project) },
    { separator: true },
    { label: 'Configuración del proyecto', icon: 'edit', run: () => editProjectSettings(project) }
  ];
}

async function editProjectSettings(project: ProjectSummary): Promise<void> {
  const result = await openProjectSettings(project);
  if (result.trash) {
    await trashProject(project);
    return;
  }
  const details = result.details;
  if (!details) return;
  setProjects(projects.map((item) => (item.id === project.id ? { ...item, name: details.name } : item)));
  if (projectId === project.id) setProjectName(details.name);
  invalidateProjectContent(project.id);
  await load({ force: true });
  report(`Se guardó la configuración de ${details.name}.`);
}

async function trashProject(project: ProjectSummary): Promise<void> {
  const ok = await confirmDialog({
    title: `¿Mover "${project.name}" a la papelera?`,
    message: 'El proyecto dejará de aparecer en tu biblioteca. Podrás restaurarlo desde la Papelera.',
    confirmLabel: 'Mover a la papelera',
    danger: true
  });
  if (!ok) return;
  const response = await window.api.freeframe.deleteProject(project.id);
  if (!response.ok) { reportError(response.error); return; }
  setProjects(projects.filter((item) => item.id !== project.id));
  folderTrees.delete(project.id);
  invalidateProjectContent(project.id);
  goRoot();
  await load({ force: true });
}
