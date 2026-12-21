/**
 * Tipos locales de la vista Biblioteca.
 */

import type { AssetSummary, AssetVersionSummary, FolderSummary, FreeFrameSession, ProjectSummary } from '../../../../shared/contracts/index.js';
import type { FloatingMenuAction, FloatingMenuEntry } from '../../../core/floating-menu.js';
import { projectId, projectName, projects } from './state.js';

export type ViewKind = 'root' | 'folder' | 'asset' | 'trash';
export type AccountState = {
  loggedIn: boolean;
  canPersist: boolean;
  offline: boolean;
  session: (FreeFrameSession & { userId?: string }) | null;
};
export type FolderListing = { kind: 'folder'; key: string; folders: FolderSummary[]; assets: AssetSummary[] };
export type CurrentListing = { kind: 'projects' } | FolderListing | { kind: 'trash' };
export type FolderViewData = { folders: FolderSummary[]; assets: AssetSummary[] };
export type AssetViewData = { asset: AssetSummary; versions: AssetVersionSummary[] };
export type OwnedTrashItem<T> = T & { trashProjectId: string; trashProjectName: string };
export type TrashData = {
  projects: ProjectSummary[];
  folders: Array<OwnedTrashItem<FolderSummary>>;
  assets: Array<OwnedTrashItem<AssetSummary>>;
  failedProjects: string[];
};
export type CacheValue = ProjectSummary[] | FolderViewData | AssetViewData | TrashData;
export type SaveResult = { ok: true } | { ok: false; error: string };
export type DropTarget = {
  projectId: string;
  projectName: string;
  folderId: string | null;
  folderName?: string;
};
export type InternalDragEntry = { type: 'asset' | 'folder'; id: string; projectId: string; name: string };
export type MenuAction = FloatingMenuAction;
export type MenuEntry = FloatingMenuEntry;

export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
