/**
 * Ubicacion recordada entre sesiones.
 */

import type { TrailStep } from '../uploads-model.js';
import { detailNode, gridNode } from './dom-refs.js';
import { currentAsset, currentFolderId, projectId, projectName, setCurrentAsset, setCurrentFolderId, setPendingScrollTop, setPendingSelectedEntryId, setProjectId, setProjectName, setTrail, setView, trail, view } from './state.js';
import type { ViewKind } from './types.js';

const NAVIGATION_KEY = 'freeframe.library.location';
let navigationSaveTimer: number | null = null;
function selectedEntryId(): string | null {
  const active = document.activeElement instanceof HTMLElement
    ? document.activeElement.closest<HTMLElement>('[data-entry-id]')
    : null;
  return active?.dataset.entryId || null;
}

export function saveNavigation(): void {
  try {
    sessionStorage.setItem(NAVIGATION_KEY, JSON.stringify({
      view,
      projectId,
      projectName,
      currentFolderId,
      currentAsset: currentAsset ? { id: currentAsset.id, name: currentAsset.name } : null,
      trail,
      scrollTop: view === 'asset'
        ? (detailNode.querySelector<HTMLElement>('.detail-scroll')?.scrollTop || detailNode.scrollTop)
        : gridNode.scrollTop,
      selectedEntryId: selectedEntryId()
    }));
  } catch { /* La navegación persistida es solo una mejora de continuidad. */ }
}

export function scheduleNavigationSave(): void {
  if (navigationSaveTimer !== null) window.clearTimeout(navigationSaveTimer);
  navigationSaveTimer = window.setTimeout(() => {
    navigationSaveTimer = null;
    saveNavigation();
  }, 150);
}

export function restoreNavigation(): void {
  try {
    const raw = sessionStorage.getItem(NAVIGATION_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as {
      view?: ViewKind; projectId?: string | null; projectName?: string;
      currentFolderId?: string | null; currentAsset?: { id?: string; name?: string } | null;
      trail?: TrailStep[]; scrollTop?: number; selectedEntryId?: string | null;
    };
    if (saved.view === 'root') return;
    if (saved.view === 'trash') {
      setView('trash');
      setProjectId(null);
      setProjectName('');
      setCurrentFolderId(null);
      setCurrentAsset(null);
      setTrail([]);
    } else {
      if (!saved.projectId || (saved.view !== 'folder' && saved.view !== 'asset')) return;
      // Tras la comprobacion de arriba el proyecto existe: se guarda aparte
      // para construir la miga y el video sin volver a verificarlo.
      const ownerId = saved.projectId;
      const ownerName = saved.projectName || saved.projectId;
      const folderId = saved.currentFolderId || null;
      setView(saved.view);
      setProjectId(ownerId);
      setProjectName(ownerName);
      setCurrentFolderId(folderId);
      setTrail(Array.isArray(saved.trail) ? saved.trail : [{ type: 'project', id: ownerId, name: ownerName }]);
      setCurrentAsset(saved.view === 'asset' && saved.currentAsset?.id
        ? { id: saved.currentAsset.id, name: saved.currentAsset.name || 'Video', project_id: ownerId, folder_id: folderId }
        : null);
      if (saved.view === 'asset' && !currentAsset) setView('folder');
    }
    setPendingScrollTop(typeof saved.scrollTop === 'number' && Number.isFinite(saved.scrollTop)
      ? Math.max(0, saved.scrollTop) : null);
    setPendingSelectedEntryId(saved.selectedEntryId || null);
  } catch { sessionStorage.removeItem(NAVIGATION_KEY); }
}

gridNode.addEventListener('scroll', scheduleNavigationSave, { passive: true });
window.addEventListener('beforeunload', saveNavigation);
