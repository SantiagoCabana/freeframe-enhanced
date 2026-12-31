/**
 * Nodos del DOM que usa la vista Biblioteca.
 *
 * Se resuelven una vez al cargar el modulo: el panel entero vive en
 * index.html, asi que las referencias no cambian durante la sesion.
 */

import { byId } from '../../../core/dom.js';

export const panelNode = byId<HTMLElement>('panel-remote');
export const summaryNode = byId<HTMLElement>('remote-summary');
export const gridNode = byId<HTMLElement>('remote-grid');
export const detailNode = byId<HTMLElement>('remote-detail');
export const barNode = byId<HTMLElement>('remote-bar');
export const titleNode = byId<HTMLElement>('remote-title');
export const breadcrumbsNode = byId<HTMLElement>('remote-breadcrumbs');
export const newProjectBtn = byId<HTMLButtonElement>('remote-new-project');
export const sidebarNewProjectBtn = byId<HTMLButtonElement>('remote-sidebar-new-project');
export const newFolderBtn = byId<HTMLButtonElement>('remote-new-folder');
export const folderMenuBtn = byId<HTMLButtonElement>('remote-folder-menu');
export const refreshBtn = byId<HTMLButtonElement>('remote-refresh');

export const sidebarNode = byId<HTMLElement>('remote-sidebar');
const brandZone = byId<HTMLElement>('app-brand-zone');
export const treeNode = byId<HTMLElement>('remote-tree');
export const storageNode = byId<HTMLElement>('remote-storage');
export const storageValue = byId<HTMLElement>('remote-storage-value');
export const storageBar = byId<HTMLElement>('remote-storage-bar');
export const storageFill = byId<HTMLElement>('remote-storage-fill');
export const sidebarToggleBtn = byId<HTMLButtonElement>('remote-sidebar-toggle');

export const viewControlsNode = byId<HTMLElement>('remote-view-controls');
export const appearanceBtn = byId<HTMLButtonElement>('remote-appearance');
export const sortBtn = byId<HTMLButtonElement>('remote-sort');
export const toastNode = byId<HTMLElement>('remote-toast');
export const uploadHint = byId<HTMLElement>('remote-upload-hint');

export const dropOverlay = byId<HTMLElement>('remote-drop-overlay');
export const dropText = byId<HTMLElement>('remote-drop-text');

export const accountText = byId<HTMLElement>('ff-account-text');
export const accountActions = byId<HTMLElement>('ff-account-actions');
export const accountDot = byId<HTMLElement>('ff-dot');
export const accountTrigger = byId<HTMLButtonElement>('ff-account-trigger');
export const accountMenu = byId<HTMLElement>('ff-account-menu');
export const accountAvatar = byId<HTMLElement>('ff-account-avatar');

export const loginScreen = byId<HTMLElement>('ff-login-screen');
export const workspaceNode = byId<HTMLElement>('remote-workspace');
export const loginForm = byId<HTMLFormElement>('ff-login-form');
export const emailInput = byId<HTMLInputElement>('ff-email');
export const passwordInput = byId<HTMLInputElement>('ff-password');
export const loginError = byId<HTMLElement>('ff-login-error');
export const loginBtn = byId<HTMLButtonElement>('ff-login-btn');
export const loginServerHint = byId<HTMLElement>('ff-login-server-hint');
