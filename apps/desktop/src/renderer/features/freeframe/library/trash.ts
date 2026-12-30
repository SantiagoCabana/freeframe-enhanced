/**
 * Papelera y purga definitiva.
 */

import type { AssetSummary, FolderSummary, IpcResult } from '../../../../shared/contracts/index.js';
import { emptyState } from '../../../core/dom.js';
import { icon } from '../../../core/icons.js';
import { confirmDialog } from '../../../core/prompt-dialog.js';
import { report, reportError } from './actions.js';
import { setCounts } from './feedback.js';
import { cachedRead, invalidateContent, viewCache } from './cache.js';
import { buildEntry } from './entries.js';
import { load } from './lifecycle.js';
import { reloadProjectTree } from './sidebar-tree.js';
import { loadGeneration, projects, setCurrentListing, setProjects, view } from './state.js';
import type { MenuEntry, OwnedTrashItem, TrashData } from './types.js';
import { replaceGrid, showGrid } from './views.js';

export function renderTrashView(data: TrashData): void {
  showGrid();
  setCurrentListing({ kind: 'trash' });
  const items = [
    ...(data.projects || []).map((item) => ({ ...item, kind: 'project' as const })),
    ...(data.folders || []).map((item) => ({ ...item, kind: 'folder' as const })),
    ...(data.assets || []).map((item) => ({ ...item, kind: 'asset' as const }))
  ];
  setCounts(`${items.length} ${items.length === 1 ? 'elemento' : 'elementos'}`);
  if (data.failedProjects.length) {
    reportError(`No se pudo consultar la papelera de: ${data.failedProjects.join(', ')}`, { level: 'warning' });
  }

  if (!items.length) {
    replaceGrid(emptyState('La papelera está vacía.'), true);
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const item of items) {
    const restore = async () => {
      const result = item.kind === 'project'
        ? await window.api.freeframe.restoreProject(item.id)
        : item.kind === 'folder'
          ? await window.api.freeframe.restoreFolder(item.id)
          : await window.api.freeframe.restoreAsset(item.id);
      if (!result.ok) { reportError(result.error); return; }
      if (item.kind !== 'project') await reloadProjectTree(item.trashProjectId);
      setProjects([]);
      invalidateContent();
      await load({ force: true });
    };
    const actions: MenuEntry[] = [{ label: 'Restaurar', icon: 'restore', run: restore }];
    if (item.kind === 'project') {
      actions.push({
        label: 'Eliminar definitivamente', icon: 'trash', danger: true,
        run: () => purgeProject(item.name, item.id)
      });
    } else if (item.kind === 'folder') {
      actions.push({
        label: 'Eliminar definitivamente',
        icon: 'trash',
        danger: true,
        run: () => purgeFolder(item.name, item.id)
      });
    } else {
      actions.push({
        label: 'Eliminar definitivamente',
        icon: 'trash',
        danger: true,
        run: () => purgeAsset(item.name, item.id)
      });
    }

    fragment.appendChild(buildEntry({
      glyph: item.kind === 'asset' ? 'video' : 'folder',
      folder: item.kind !== 'asset',
      folderId: item.kind !== 'asset' ? item.id : null,
      name: item.name,
      meta: item.kind === 'project' ? 'Proyecto' : `${item.kind === 'folder' ? 'Carpeta' : 'Video'} · ${item.trashProjectName}`,
      // Abrir una tarjeta de Papelera nunca debe ser una acción destructiva o
      // restaurativa. Restaurar queda disponible solo en el menú explícito.
      onOpen: () => {},
      actions
    }));
  }
  replaceGrid(fragment);
}

/**
 * Motivo legible de una purga rechazada.
 *
 * El servidor responde en ingles y con frases de API; aqui se dice que paso y
 * que puede hacer el usuario. Lo que ya no esta en la papelera se refresca
 * aparte: lo normal es que otro equipo lo haya borrado o restaurado antes.
 */
function purgeError(error: string | null | undefined): string {
  const text = String(error || '');
  if (/not in the trash|not found/i.test(text)) {
    return 'Ya no estaba en la papelera: otra persona pudo borrarlo o restaurarlo. Se actualizó la lista.';
  }
  if (/owner role required/i.test(text)) return 'Solo el propietario del proyecto puede eliminarlo definitivamente.';
  if (/requires|not a project member|forbidden/i.test(text)) return 'No tienes permiso para eliminarlo definitivamente.';
  return text ? `No se pudo eliminar definitivamente: ${text}` : 'No se pudo eliminar definitivamente.';
}

/** "12 archivos", y un aviso si alguno no se pudo borrar del almacenamiento. */
function purgedFiles(removed: number, failed: number): string {
  const files = `${removed} ${removed === 1 ? 'archivo' : 'archivos'}`;
  return failed ? `${files}; ${failed} no se pudieron borrar del almacenamiento` : files;
}

async function refreshAfterFailedPurge(error: string | null | undefined): Promise<void> {
  reportError(purgeError(error));
  if (/not in the trash|not found/i.test(String(error || ''))) {
    invalidateContent('trash:global');
    await load({ force: true });
    reportError(purgeError(error), { log: false });
  }
}

/**
 * Borrado definitivo de un video que ya esta en la papelera. El servidor es
 * quien decide que claves borrar: aqui solo se pide y se refresca la vista.
 */
export async function purgeAsset(name: string, assetId: string): Promise<void> {
  const ok = await confirmDialog({
    title: `¿Eliminar "${name}" definitivamente?`,
    message: 'Se borrarán el video y sus archivos del almacenamiento. Esta acción no se puede deshacer.',
    confirmLabel: 'Eliminar definitivamente',
    danger: true
  });
  if (!ok) return;

  const response = await window.api.freeframe.purgeAsset(assetId);
  if (!response.ok) { await refreshAfterFailedPurge(response.error); return; }

  const removed = response.data?.deletedObjects || 0;
  const failed = response.data?.failedObjects || 0;
  const cached = viewCache.get('trash:global');
  if (cached && !Array.isArray(cached) && 'assets' in cached) {
    const trash = cached as TrashData;
    trash.assets = trash.assets.filter((asset) => asset.id !== assetId);
    renderTrashView(trash);
  }
  report(`"${name}" eliminado definitivamente (${purgedFiles(removed, failed)}).`);
  invalidateContent('trash:global');
  invalidateContent(`asset:${assetId}`);
  await load({ force: true });
}

/**
 * Borrado definitivo de una carpeta que ya esta en la papelera.
 *
 * Antes esto no se ofrecia porque una carpeta puede guardar videos que no
 * aparecen en la lista de la papelera, y borrar "lo que se ve" dejaba archivos
 * pagando almacenamiento sin aviso. Ahora el sidecar recorre la carpeta y sus
 * subcarpetas y borra los videos de dentro, asi que el aviso dice con claridad
 * que se va todo el contenido.
 */
export async function purgeFolder(name: string, folderId: string): Promise<void> {
  const ok = await confirmDialog({
    title: `¿Eliminar la carpeta "${name}" definitivamente?`,
    message: 'Se borrarán también los videos que haya dentro, incluidos los de sus subcarpetas, '
      + 'junto con sus archivos del almacenamiento. Esta acción no se puede deshacer.',
    confirmLabel: 'Eliminar definitivamente',
    danger: true
  });
  if (!ok) return;

  const response = await window.api.freeframe.purgeFolder(folderId);
  if (!response.ok) { await refreshAfterFailedPurge(response.error); return; }

  const assets = response.data?.deletedAssets || 0;
  const removed = response.data?.deletedObjects || 0;
  const failed = response.data?.failedObjects || 0;
  const cached = viewCache.get('trash:global');
  if (cached && !Array.isArray(cached) && 'folders' in cached) {
    const trash = cached as TrashData;
    trash.folders = trash.folders.filter((folder) => folder.id !== folderId);
    renderTrashView(trash);
  }
  const detail = assets
    ? `${assets} ${assets === 1 ? 'video' : 'videos'} · ${purgedFiles(removed, failed)}`
    : 'estaba vacía';
  report(`"${name}" eliminada definitivamente (${detail}).`);
  invalidateContent('trash:global');
  await load({ force: true });
}

export async function purgeProject(name: string, ownerId: string): Promise<void> {
  const ok = await confirmDialog({
    title: `¿Eliminar el proyecto "${name}" definitivamente?`,
    message: 'Se borrarán inmediatamente todos sus videos, versiones, miniaturas y archivos de R2. Esta acción no se puede deshacer.',
    confirmLabel: 'Eliminar definitivamente',
    danger: true
  });
  if (!ok) return;
  const response = await window.api.freeframe.purgeProject(ownerId);
  if (!response.ok) { await refreshAfterFailedPurge(response.error); return; }
  const removed = response.data?.deletedObjects || 0;
  const failed = response.data?.failedObjects || 0;
  const cached = viewCache.get('trash:global');
  if (cached && !Array.isArray(cached) && 'projects' in cached) {
    const trash = cached as TrashData;
    trash.projects = trash.projects.filter((project) => project.id !== ownerId);
    renderTrashView(trash);
  }
  report(`"${name}" eliminado definitivamente (${purgedFiles(removed, failed)}).`);
  invalidateContent('trash:global');
  await load({ force: true });
}

export async function loadTrashView(generation: number, force = false): Promise<void> {
  showGrid();
  const key = 'trash:global';
  const cached = viewCache.get(key);
  const cachedTrash = cached && !Array.isArray(cached) && 'folders' in cached && 'assets' in cached
    ? cached as TrashData
    : null;
  if (cachedTrash) renderTrashView(cachedTrash);
  const response = await cachedRead(key, async (): Promise<IpcResult<TrashData>> => {
    const projectResponse = await window.api.freeframe.projects();
    const deletedResponse = await window.api.freeframe.deletedProjects();
    if (!projectResponse.ok && !deletedResponse.ok) {
      return { ok: false, error: projectResponse.error || deletedResponse.error || 'No se pudo leer la papelera.' };
    }
    const visibleProjects = projectResponse.ok ? projectResponse.data || [] : [];
    const reads = await Promise.all(visibleProjects.map(async (project) => ({
      project,
      response: await window.api.freeframe.trash(project.id)
    })));
    const folders: Array<OwnedTrashItem<FolderSummary>> = [];
    const assets: Array<OwnedTrashItem<AssetSummary>> = [];
    const failedProjects: string[] = [];
    for (const read of reads) {
      if (!read.response.ok) { failedProjects.push(read.project.name); continue; }
      for (const folder of read.response.data?.folders || []) {
        folders.push({ ...folder, trashProjectId: read.project.id, trashProjectName: read.project.name });
      }
      for (const asset of read.response.data?.assets || []) {
        assets.push({ ...asset, trashProjectId: read.project.id, trashProjectName: read.project.name });
      }
    }
    // FreeFrame sigue listando lo ya purgado hasta que pase su propio recolector,
    // asi que el sidecar manda las dos listas de purgados y aca se descartan. Sin
    // esto la carpeta borrada definitivamente reaparecia al recargar.
    const purgedAssets = deletedResponse.ok ? deletedResponse.data?.purgedAssetIds || [] : [];
    const purgedFolders = deletedResponse.ok ? deletedResponse.data?.purgedFolderIds || [] : [];
    return {
      ok: true,
      data: {
        projects: deletedResponse.ok ? deletedResponse.data?.projects || [] : [],
        folders: folders.filter((folder) => !purgedFolders.includes(folder.id)),
        assets: assets.filter((asset) => !purgedAssets.includes(asset.id)),
        failedProjects
      },
      ...(deletedResponse.ok ? {} : { error: deletedResponse.error })
    };
  }, force);
  if (generation !== loadGeneration || view !== 'trash') return;
  if (!response.ok) {
    reportError(response.error);
    if (!cachedTrash) replaceGrid(emptyState('No se pudo leer la papelera.'), true);
    return;
  }
  const data = response.data || { projects: [], folders: [], assets: [], failedProjects: [] };
  viewCache.set(key, data);
  renderTrashView(data);
}
