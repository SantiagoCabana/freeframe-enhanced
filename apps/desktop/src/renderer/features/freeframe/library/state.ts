import type { AssetSummary, FreeFrameServer, ProjectSummary } from '../../../../shared/contracts/index.js';
import { normalizeViewPreferences, type Customization, type TrailStep, type ViewPreferences } from '../uploads-model.js';
import type { AccountState, CurrentListing, ViewKind } from './types.js';

/**
 * Estado compartido de la vista Biblioteca.
 *
 * Son las mismas variables de modulo que antes vivian en uploads.view.ts: los
 * modulos que solo leen las importan y su codigo queda igual, porque un
 * import de ES es un enlace vivo al valor actual. Escribir si exige pasar por
 * el setter, y eso es deliberado: el compilador senala cualquier asignacion
 * directa, asi que ningun cambio de estado puede colarse sin pasar por aqui.
 */

export let view: ViewKind = 'root';
export let projectId: string | null = null;
export let projectName: string = '';
export let currentFolderId: string | null = null;
export let currentAsset: AssetSummary | null = null;
export let trail: TrailStep[] = [];
export let projects: ProjectSummary[] = [];
export let currentListing: CurrentListing | null = null;
export let accountCheckedAt: number = 0;
export let navigationRestored: boolean = false;
export let pendingScrollTop: number | null = null;
export let pendingSelectedEntryId: string | null = null;
export let account: AccountState = { loggedIn: false, canPersist: false, offline: false, session: null };
export let disposePlayer: (() => void) | null = null;
export let customization: Customization = { favorites: [], folderColors: {} };
export let viewPrefs: ViewPreferences = normalizeViewPreferences(null);
export let menuSeq: number = 0;

// La generacion invalida cargas en vuelo: si el usuario navega mientras una
// peticion viaja, la respuesta tardia se descarta al no coincidir.
export let loadGeneration = 0;

export function bumpLoadGeneration(): number {
  loadGeneration += 1;
  return loadGeneration;
}

export function setView(value: ViewKind): void {
  view = value;
}

export function setProjectId(value: string | null): void {
  projectId = value;
}

export function setProjectName(value: string): void {
  projectName = value;
}

export function setCurrentFolderId(value: string | null): void {
  currentFolderId = value;
}

export function setCurrentAsset(value: AssetSummary | null): void {
  currentAsset = value;
}

export function setTrail(value: TrailStep[]): void {
  trail = value;
}

export function setProjects(value: ProjectSummary[]): void {
  projects = value;
}

export function setCurrentListing(value: CurrentListing | null): void {
  currentListing = value;
}

export function setAccountCheckedAt(value: number): void {
  accountCheckedAt = value;
}

export function setNavigationRestored(value: boolean): void {
  navigationRestored = value;
}

export function setPendingScrollTop(value: number | null): void {
  pendingScrollTop = value;
}

export function setPendingSelectedEntryId(value: string | null): void {
  pendingSelectedEntryId = value;
}

export function setAccount(value: AccountState): void {
  account = value;
}

export function setDisposePlayer(value: (() => void) | null): void {
  disposePlayer = value;
}

export function setCustomization(value: Customization): void {
  customization = value;
}

export function setViewPrefs(value: ViewPreferences): void {
  viewPrefs = value;
}

export function setMenuSeq(value: number): void {
  menuSeq = value;
}

// Servidor de FreeFrame elegido en Herramientas. `undefined` = todavia no se
// pregunto; `null` = no hay ninguno configurado.
export let server: FreeFrameServer | null | undefined = undefined;

export function setServer(value: FreeFrameServer | null): void {
  server = value;
}
