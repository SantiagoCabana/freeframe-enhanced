/**
 * Cache de lecturas y del arbol de carpetas.
 */

import type { FolderSummary } from '../../../../shared/contracts/index.js';
import { currentFolderId, projectId } from './state.js';
import type { CacheValue } from './types.js';

export const viewCache = new Map<string, CacheValue>();
export const pendingReads = new Map<string, Promise<unknown>>();
export const ACCOUNT_TTL_MS = 2 * 60 * 1000;


// Arbol de la barra lateral: projectId -> nodos, cacheado porque `folderTree`
// devuelve el proyecto completo y volver a pedirlo en cada dibujo seria un
// viaje de red por cada tecla.
export const folderTrees = new Map<string, FolderSummary[]>();
export const folderTreeRevisions = new Map<string, number>();
export const folderTreeReads = new Map<string, { revision: number; request: Promise<FolderSummary[]> }>();
export const expanded = new Set<string>();

// Cuantos elementos se espera ver en cada carpeta (lo dice la tarjeta que la
// abre). Solo sirve para dibujar tantas tarjetas provisionales como vendran.
export const itemCountHints = new Map<string, number>();

export function folderCacheKey(owner: string | null = projectId, parent: string | null = currentFolderId): string {
  return `folder:${owner}:${parent || 'root'}`;
}

export function cachedRead<T>(key: string, read: () => Promise<T>, force = false): Promise<T> {
  if (!force && pendingReads.has(key)) return pendingReads.get(key) as Promise<T>;
  const request = Promise.resolve().then(read).finally(() => {
    if (pendingReads.get(key) === request) pendingReads.delete(key);
  });
  pendingReads.set(key, request);
  return request;
}

export function invalidateContent(key?: string): void {
  if (key) viewCache.delete(key);
  else viewCache.clear();
}

export function invalidateProjectContent(id: string | null = projectId): void {
  if (!id) return;
  for (const key of viewCache.keys()) {
    if (key === `trash:${id}` || key.startsWith(`folder:${id}:`)) viewCache.delete(key);
  }
  viewCache.delete('projects');
  viewCache.delete('trash:global');
}
