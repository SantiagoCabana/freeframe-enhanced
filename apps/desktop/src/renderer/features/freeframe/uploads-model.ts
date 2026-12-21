'use strict';

import type { ShareSummary } from '../../../shared/contracts/index.js';

export type FavoriteType = 'project' | 'folder' | 'asset';
export type ViewMode = 'grid' | 'list';
export type ViewFilter = 'all' | 'folders' | 'videos';
export type ViewSort = 'modified' | 'name' | 'recent';
export type TrailStep = { type: FavoriteType; id: string; name: string };
export type Favorite = { type: 'folder'; id: string; name: string; projectId: string; projectName?: string };
export type Customization = { favorites: Favorite[]; folderColors: Record<string, string> };
export type ViewPreferences = {
  mode: ViewMode;
  filter: ViewFilter;
  sort: ViewSort;
  sidebarCollapsed: boolean;
};
export type SortableEntry = { id: string; name?: string; created_at?: string; updated_at?: string };

export const DEFAULT_VIEW: ViewPreferences = {
  mode: 'grid',
  filter: 'all',
  sort: 'modified',
  sidebarCollapsed: false
};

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

export function normalizeViewPreferences(raw: unknown): ViewPreferences {
  const source = raw && typeof raw === 'object' ? raw as Partial<ViewPreferences> : {};
  return {
    mode: source.mode === 'list' ? 'list' : 'grid',
    filter: source.filter && ['all', 'folders', 'videos'].includes(source.filter) ? source.filter : 'all',
    sort: source.sort && ['modified', 'name', 'recent'].includes(source.sort) ? source.sort : 'modified',
    sidebarCollapsed: source.sidebarCollapsed === true
  };
}

function timeOf(item: SortableEntry, field: 'created' | 'updated'): number {
  const raw = field === 'created' ? (item.created_at || item.updated_at) : (item.updated_at || item.created_at);
  if (!raw) return 0;
  const normalized = raw.includes(' ') ? `${raw.replace(' ', 'T')}Z` : raw;
  const time = new Date(normalized).getTime();
  return Number.isNaN(time) ? 0 : time;
}

export function sortLibraryEntries<T extends SortableEntry>(
  items: T[],
  type: FavoriteType,
  preferences: ViewPreferences,
  isFavorite: (type: FavoriteType, id: string) => boolean
): T[] {
  const rank = (item: T): number => (isFavorite(type, item.id) ? 0 : 1);
  return [...items].sort((a, b) => {
    const byFavorite = rank(a) - rank(b);
    if (byFavorite !== 0) return byFavorite;
    if (preferences.sort === 'name') {
      return String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' });
    }
    if (preferences.sort === 'recent') return timeOf(b, 'created') - timeOf(a, 'created');
    return timeOf(b, 'updated') - timeOf(a, 'updated');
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
