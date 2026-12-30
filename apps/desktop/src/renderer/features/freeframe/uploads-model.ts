'use strict';

import type { ShareSummary } from '../../../shared/contracts/index.js';

export type FavoriteType = 'project' | 'folder' | 'asset';
export type ViewMode = 'grid' | 'list';
export type ViewFilter = 'all' | 'folders' | 'videos';
export type ViewSort = 'modified' | 'name';
export type SortDirection = 'asc' | 'desc';
export type CardSize = 'small' | 'medium' | 'large';
export type TitleLines = 1 | 2 | 3;
export type TrailStep = { type: FavoriteType; id: string; name: string };
export type Favorite = { type: 'folder'; id: string; name: string; projectId: string; projectName?: string };
export type Customization = { favorites: Favorite[]; folderColors: Record<string, string> };
/** Apariencia y orden de una lista; la raiz y los proyectos guardan la suya. */
export type LibraryLayout = {
  mode: ViewMode;
  size: CardSize;
  showInfo: boolean;
  titleLines: TitleLines;
  filter: ViewFilter;
  sort: ViewSort;
  direction: SortDirection;
};
export type ViewPreferences = {
  root: LibraryLayout;
  project: LibraryLayout;
  sidebarCollapsed: boolean;
};
export type SortableEntry = { id: string; name?: string; created_at?: string; updated_at?: string };

export const DEFAULT_LAYOUT: LibraryLayout = {
  mode: 'grid',
  size: 'medium',
  showInfo: true,
  titleLines: 1,
  filter: 'all',
  sort: 'modified',
  direction: 'desc'
};

export const DEFAULT_VIEW: ViewPreferences = {
  root: { ...DEFAULT_LAYOUT },
  project: { ...DEFAULT_LAYOUT },
  sidebarCollapsed: false
};

/** Al cambiar de criterio se empieza por el sentido natural de cada uno. */
export function defaultDirection(sort: ViewSort): SortDirection {
  return sort === 'name' ? 'asc' : 'desc';
}

export function normalizeCustomization(raw: unknown): Customization {
  const source = raw && typeof raw === 'object' ? raw as Partial<Customization> : {};
  const favorites = Array.isArray(source.favorites) ? source.favorites : [];
  const colors = source.folderColors && typeof source.folderColors === 'object'
    ? source.folderColors
    : {};

  return {
    favorites: favorites.filter((item): item is Favorite => Boolean(
      item && item.type === 'folder' && item.id && item.name && item.projectId
    )),
    folderColors: { ...colors }
  };
}

function normalizeLayout(raw: unknown, fallback: Partial<LibraryLayout> = {}): LibraryLayout {
  const source = { ...fallback, ...(raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}) };
  // 'recent' (fecha de subida) ya no existe: se ordena por la ultima modificacion.
  const sort: ViewSort = source.sort === 'name' ? 'name' : 'modified';
  const direction: SortDirection = source.direction === 'asc' || source.direction === 'desc'
    ? source.direction
    : defaultDirection(sort);
  const lines = Number(source.titleLines);
  return {
    mode: source.mode === 'list' ? 'list' : 'grid',
    size: source.size === 'small' || source.size === 'large' ? source.size : 'medium',
    showInfo: source.showInfo !== false,
    titleLines: lines === 2 || lines === 3 ? lines : 1,
    filter: source.filter === 'folders' || source.filter === 'videos' ? source.filter : 'all',
    sort,
    direction
  };
}

export function normalizeViewPreferences(raw: unknown): ViewPreferences {
  const source = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  // Las versiones anteriores guardaban una sola vista plana para todo.
  const legacy: Partial<LibraryLayout> = {};
  if (source.mode === 'list' || source.mode === 'grid') legacy.mode = source.mode;
  if (typeof source.filter === 'string') legacy.filter = source.filter as ViewFilter;
  if (source.sort === 'name') legacy.sort = 'name';
  const { filter: _ignored, ...rootLegacy } = legacy;
  return {
    root: normalizeLayout(source.root, rootLegacy),
    project: normalizeLayout(source.project, legacy),
    sidebarCollapsed: source.sidebarCollapsed === true
  };
}

function timeOf(item: SortableEntry): number {
  const raw = item.updated_at || item.created_at;
  if (!raw) return 0;
  const normalized = raw.includes(' ') ? `${raw.replace(' ', 'T')}Z` : raw;
  const time = new Date(normalized).getTime();
  return Number.isNaN(time) ? 0 : time;
}

export function sortLibraryEntries<T extends SortableEntry>(
  items: T[],
  type: FavoriteType,
  order: Pick<LibraryLayout, 'sort' | 'direction'>,
  isFavorite: (type: FavoriteType, id: string) => boolean
): T[] {
  const rank = (item: T): number => (isFavorite(type, item.id) ? 0 : 1);
  const sign = order.direction === 'asc' ? 1 : -1;
  return [...items].sort((a, b) => {
    const byFavorite = rank(a) - rank(b);
    if (byFavorite !== 0) return byFavorite;
    if (order.sort === 'name') {
      return sign * String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base', numeric: true });
    }
    return sign * (timeOf(a) - timeOf(b));
  });
}

export function shareTags(share: ShareSummary): Array<{ text: string; tone: string }> {
  const tags: Array<{ text: string; tone: string }> = [];
  tags.push(share.visibility === 'secure'
    ? { text: 'Solo usuarios de FreeFrame', tone: 'is-private' }
    : { text: 'Público', tone: 'is-public' });
  if (share.has_password) tags.push({ text: 'Con contraseña', tone: 'is-locked' });
  if (share.permission === 'comment') tags.push({ text: 'Permite comentar', tone: '' });
  if (share.permission === 'approve') tags.push({ text: 'Revisar y aprobar', tone: '' });
  if (share.allow_download) tags.push({ text: 'Descarga permitida', tone: '' });
  return tags;
}

export function pickActiveShare(shares: ShareSummary[] | null | undefined): ShareSummary | null {
  const now = Date.now();
  return (shares || []).find((share) => {
    if (!share?.token || share.is_enabled === false) return false;
    if (!share.expires_at) return true;
    const expires = new Date(share.expires_at).getTime();
    return Number.isNaN(expires) || expires > now;
  }) || null;
}
