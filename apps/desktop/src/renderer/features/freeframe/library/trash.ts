/**
 * Papelera y purga definitiva.
 */

import type { AssetSummary, FolderSummary, IpcResult, OrphanScanResult } from '../../../../shared/contracts/index.js';
import { emptyState } from '../../../core/dom.js';
import { formatSize } from '../../../core/format.js';
import { icon } from '../../../core/icons.js';
import { confirmDialog } from '../../../core/prompt-dialog.js';
import { report } from './actions.js';
import { cachedRead, invalidateContent, viewCache } from './cache.js';
import { orphansBtn } from './dom-refs.js';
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
  const partial = data.failedProjects.length
    ? ` · No se pudo consultar: ${data.failedProjects.join(', ')}`
    : '';
  report(`${items.length} ${items.length === 1 ? 'elemento' : 'elementos'} en la papelera${partial}`);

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
      if (!result.ok) { report(result.error); return; }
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
 * Borrado definitivo de un video que ya esta en la papelera. El sidecar es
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
  if (!response.ok) { report(response.error); return; }

  const removed = response.data?.deletedObjects || 0;
  const cached = viewCache.get('trash:global');
  if (cached && !Array.isArray(cached) && 'assets' in cached) {
    const trash = cached as TrashData;
    trash.assets = trash.assets.filter((asset) => asset.id !== assetId);
    renderTrashView(trash);
  }
  report(`"${name}" eliminado definitivamente (${removed} ${removed === 1 ? 'archivo' : 'archivos'}).`);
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
  if (!response.ok) { report(response.error); return; }

  const assets = response.data?.deletedAssets || 0;
  const removed = response.data?.deletedObjects || 0;
  const cached = viewCache.get('trash:global');
  if (cached && !Array.isArray(cached) && 'folders' in cached) {
    const trash = cached as TrashData;
    trash.folders = trash.folders.filter((folder) => folder.id !== folderId);
    renderTrashView(trash);
  }
  const detail = assets
    ? `${assets} ${assets === 1 ? 'video' : 'videos'} · ${removed} ${removed === 1 ? 'archivo' : 'archivos'}`
    : 'estaba vacía';
  report(`"${name}" eliminada definitivamente (${detail}).`);
  invalidateContent('trash:global');
  await load({ force: true });
}

/**
 * Busca y borra archivos sueltos del almacenamiento.
 *
 * Una subida que se corta a medias (cierre de la aplicacion, corte de red)
 * deja segmentos ya escritos en el bucket sin ningun video que los reclame.
 * El trabajo real lo hace el sidecar, que es quien tiene las credenciales: de
 * ahi que esto funcione igual desde cualquier equipo.
 */
async function sweepOrphans(): Promise<void> {
  const owned = projects.filter((project) => (project.role || 'owner') === 'owner');
  if (!owned.length) { report('Solo el propietario de un proyecto puede liberar espacio.'); return; }

  orphansBtn.disabled = true;
  try {
    report('Buscando archivos sueltos…');
    const scans = await Promise.all(owned.map(async (project) => ({
      project,
      response: await window.api.freeframe.scanOrphans(project.id)
    })));

    const found = scans.filter((scan) => scan.response.ok && (scan.response.data?.objects || 0) > 0);
    const failed = scans.filter((scan) => !scan.response.ok).map((scan) => scan.project.name);
    const partial = failed.length ? ` · No se pudo revisar: ${failed.join(', ')}` : '';

    if (!found.length) {
      report(`No hay archivos sueltos que borrar${partial}`);
      return;
    }

    const total = (pick: (data: OrphanScanResult) => number): number => found.reduce(
      (sum, scan) => sum + (scan.response.data ? pick(scan.response.data) : 0),
      0
    );
    const objects = total((data) => data.objects);
    const bytes = total((data) => data.sizeBytes);
    const size = formatSize(bytes) || 'un tamaño mínimo';
    const hours = found[0]?.response.data?.minAgeHours || 6;

    // Desglose por origen: el usuario necesita ver que ahi no hay ningun video
    // suyo antes de aceptar un borrado que no se puede deshacer.
    const parts: string[] = [];
    const interrupted = total((data) => data.staleUploadObjects);
    const aborted = total((data) => data.abortedObjects);
    const unregistered = total((data) => data.neverRegisteredObjects);
    if (interrupted) parts.push(`${interrupted} de subidas interrumpidas`);
    if (aborted) parts.push(`${aborted} de subidas canceladas`);
    if (unregistered) parts.push(`${unregistered} sin registro en el servidor`);
    const detail = parts.length ? ` Son ${parts.join(', ')}.` : '';

    const ok = await confirmDialog({
      title: '¿Borrar los archivos sueltos?',
      message: `Se encontraron ${objects} ${objects === 1 ? 'archivo' : 'archivos'} de subidas que nunca llegaron `
        + `a ser un video, con ${size} en total.${detail} No se toca ningún video tuyo: ni los que están en uso `
        + `ni los que tengas en la papelera, que se borran con su propio botón. `
        + `Tampoco se toca lo subido en las últimas ${hours} horas, por si hay una subida en curso.`,
      confirmLabel: 'Borrar y liberar espacio',
      danger: true
    });
    if (!ok) { report(''); return; }

    report('Borrando archivos sueltos…');
    let deleted = 0;
    let freed = 0;
    const errors: string[] = [];
    for (const scan of found) {
      const keys = scan.response.data?.keys || [];
      if (!keys.length) continue;
      const result = await window.api.freeframe.purgeOrphans(scan.project.id, keys);
      if (!result.ok) { errors.push(scan.project.name); continue; }
      deleted += result.data?.deletedObjects || 0;
      freed += result.data?.sizeBytes || 0;
    }

    const failedPurge = errors.length ? ` · No se pudo borrar en: ${errors.join(', ')}` : '';
    const freedLabel = formatSize(freed);
    report(`Se borraron ${deleted} ${deleted === 1 ? 'archivo' : 'archivos'}`
      + `${freedLabel ? ` y se liberaron ${freedLabel}` : ''}.${failedPurge}`);
  } finally {
    orphansBtn.disabled = false;
  }
}
orphansBtn.addEventListener('click', sweepOrphans);

export async function purgeProject(name: string, ownerId: string): Promise<void> {
  const ok = await confirmDialog({
    title: `¿Eliminar el proyecto "${name}" definitivamente?`,
    message: 'Se borrarán inmediatamente todos sus videos, versiones, miniaturas y archivos de R2. Esta acción no se puede deshacer.',
    confirmLabel: 'Eliminar definitivamente',
    danger: true
  });
  if (!ok) return;
  const response = await window.api.freeframe.purgeProject(ownerId);
  if (!response.ok) { report(response.error); return; }
  const removed = response.data?.deletedObjects || 0;
  const cached = viewCache.get('trash:global');
  if (cached && !Array.isArray(cached) && 'projects' in cached) {
    const trash = cached as TrashData;
    trash.projects = trash.projects.filter((project) => project.id !== ownerId);
    renderTrashView(trash);
  }
  report(`"${name}" eliminado definitivamente (${removed} ${removed === 1 ? 'archivo' : 'archivos'}).`);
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
    report(response.error);
    if (!cachedTrash) replaceGrid(emptyState('No se pudo leer la papelera.'), true);
    return;
  }
  const data = response.data || { projects: [], folders: [], assets: [], failedProjects: [] };
  viewCache.set(key, data);
  renderTrashView(data);
}
