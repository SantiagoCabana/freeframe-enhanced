'use strict';

import { el, clear } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { formatSize } from '../../core/format.js';
import { askText } from '../../core/prompt-dialog.js';
import type { FolderSummary, ProjectSummary } from '../../../shared/contracts/index.js';

type LocationType = 'project' | 'folder';
type LocationNode = FolderSummary & { itemCount?: number; children?: LocationNode[] };
type LocationProject = ProjectSummary & { asset_count?: number; storage_bytes?: number };
interface Favorite { type: LocationType; id: string }
export interface PickedLocation { projectId: string; projectName: string; folderId: string | null }
export interface LocationPickerOptions {
  favorites?: Favorite[];
  fixedProject?: ProjectSummary;
  excludedFolderIds?: string[];
  title?: string;
  confirmLabel?: string;
  allowCreateProject?: boolean;
  allowCreateFolder?: boolean;
}

function childrenOf(nodes: LocationNode[], parentId: string | null): LocationNode[] {
  if (!parentId) return nodes || [];
  const visit = (items: LocationNode[]): LocationNode[] | null => {
    for (const item of items || []) {
      if (item.id === parentId) return item.children || [];
      const found = visit(item.children || []);
      if (found) return found;
    }
    return null;
  };
  return visit(nodes) || [];
}

export function openLocationPicker({ favorites = [], fixedProject, excludedFolderIds = [],
  title = 'Seleccionar ubicación', confirmLabel = 'Guardar aquí',
  allowCreateProject = true, allowCreateFolder = true }: LocationPickerOptions = {}): Promise<PickedLocation | null> {
  return new Promise<PickedLocation | null>(async (resolve) => {
    let projects: LocationProject[] = [];
    let project: LocationProject | null = null;
    let folder: LocationNode | null = null;
    let tree: LocationNode[] = [];
    let trail: Array<{ id: string; name: string }> = [];

    const backdrop = el('div', 'modal-backdrop');
    backdrop.id = 'location-picker-modal';
    const dialog = el('section', 'location-picker-dialog');
    const header = el('header', 'prompt-header');
    header.appendChild(el('h2', null, title));
    const close = el('button', 'icon-btn', '✕');
    close.type = 'button';
    close.setAttribute('aria-label', 'Cerrar');
    header.appendChild(close);

    const body = el('div', 'location-picker-body');
    const crumbs = el('div', 'location-picker-crumbs');
    const search = document.createElement('input');
    search.type = 'search';
    search.placeholder = 'Buscar proyectos o carpetas';
    search.className = 'location-picker-search';
    const grid = el('div', 'location-picker-grid');
    const error = el('p', 'form-error');
    error.hidden = true;
    body.append(crumbs, search, grid, error);

    const footer = el('footer', 'prompt-footer location-picker-footer');
    const createProject = el('button', 'mini-btn', '＋ Proyecto');
    createProject.type = 'button';
    const createFolder = el('button', 'mini-btn', '＋ Carpeta');
    createFolder.type = 'button';
    const spacer = el('span', 'location-picker-spacer');
    const cancel = el('button', 'mini-btn', 'Cancelar');
    cancel.type = 'button';
    const choose = el('button', 'mini-btn settings-save', 'Guardar aquí');
    choose.type = 'button';
    footer.append(createProject, createFolder, spacer, cancel, choose);
    dialog.append(header, body, footer);
    backdrop.appendChild(dialog);

    const finish = (result: PickedLocation | null): void => {
      document.removeEventListener('keydown', keydown, true);
      backdrop.remove();
      resolve(result);
    };
    const keydown = (event: KeyboardEvent): void => { if (event.key === 'Escape') finish(null); };

    const favored = (item: { id: string }, type: LocationType): boolean => favorites.some((entry) => entry.type === type && entry.id === item.id);
    const sort = <T extends { id: string; name: string }>(items: T[], type: LocationType): T[] => [...items].sort((a, b) =>
      Number(favored(b, type)) - Number(favored(a, type)) || String(a.name).localeCompare(String(b.name), 'es'));

    const loadTree = async (): Promise<void> => {
      if (!project) return;
      const response = await window.api.freeframe.folderTree(project.id);
      if (!response || !response.ok) throw new Error((response && response.error) || 'No se pudieron leer las carpetas.');
      tree = (response.data || []) as LocationNode[];
    };

    const enterProject = async (next: LocationProject): Promise<void> => {
      project = next;
      folder = null;
      trail = [];
      search.value = '';
      await loadTree();
      render();
    };

    const makeCard = (item: LocationProject | LocationNode, type: LocationType, onOpen: () => void | Promise<void>): HTMLButtonElement => {
      const button = el('button', 'location-card');
      button.type = 'button';
      const count = type === 'project'
        ? Number((item as LocationProject).asset_count ?? (item as LocationProject).assetCount ?? 0)
        : Number((item as LocationNode).item_count ?? (item as LocationNode).itemCount ?? 0);
      const size = type === 'project'
        ? formatSize(Number((item as LocationProject).storage_bytes ?? (item as LocationProject).storageBytes ?? 0))
        : '';
      const unit = type === 'project'
        ? (count === 1 ? 'video' : 'videos')
        : (count === 1 ? 'elemento' : 'elementos');
      const meta = [Number.isFinite(count) ? `${count} ${unit}` : '', size].filter(Boolean).join(' · ');
      button.append(
        icon('folder', 'location-card-icon'),
        el('strong', null, item.name),
        el('span', 'location-card-meta', meta)
      );
      if (favored(item, type)) button.appendChild(icon('star', 'location-card-star'));
      button.addEventListener('click', onOpen);
      return button;
    };

    const render = (): void => {
      clear(crumbs);
      clear(grid);
      error.hidden = true;
      const root = el('button', project ? 'crumb' : 'crumb is-current', fixedProject ? fixedProject.name : 'Proyectos');
      root.type = 'button';
      root.disabled = fixedProject ? !folder : !project;
      root.addEventListener('click', () => {
        if (fixedProject) { project = projects[0] || null; folder = null; trail = []; }
        else { project = null; folder = null; trail = []; }
        render();
      });
      crumbs.appendChild(root);
      if (project && !fixedProject) {
        crumbs.appendChild(el('span', 'crumb-separator', '›'));
        const projectCrumb = el('button', folder ? 'crumb' : 'crumb is-current', project.name);
        projectCrumb.type = 'button';
        projectCrumb.disabled = !folder;
        projectCrumb.addEventListener('click', () => { folder = null; trail = []; render(); });
        crumbs.appendChild(projectCrumb);
      }
      trail.forEach((step, index) => {
        crumbs.appendChild(el('span', 'crumb-separator', '›'));
        const button = el('button', index === trail.length - 1 ? 'crumb is-current' : 'crumb', step.name);
        button.type = 'button';
        button.disabled = index === trail.length - 1;
        button.addEventListener('click', () => {
          trail = trail.slice(0, index + 1);
          folder = trail[index] || null;
          render();
        });
        crumbs.appendChild(button);
      });

      const query = search.value.trim().toLocaleLowerCase('es');
      const source: Array<LocationProject | LocationNode> = project ? childrenOf(tree, folder?.id || null) : projects;
      const type: LocationType = project ? 'folder' : 'project';
      const excluded = new Set(excludedFolderIds);
      const visible = sort(source, type).filter((item) => (
        (type !== 'folder' || !excluded.has(item.id))
        && (!query || item.name.toLocaleLowerCase('es').includes(query))
      ));
      for (const item of visible) {
        grid.appendChild(makeCard(item, type, async () => {
          if (!project) await enterProject(item);
           else { folder = item as LocationNode; trail.push({ id: item.id, name: item.name }); search.value = ''; render(); }
        }));
      }
      if (!visible.length) grid.appendChild(el('p', 'empty-hint', query ? 'No hay coincidencias.' : 'No hay carpetas aquí.'));
      createFolder.hidden = !project || !allowCreateFolder;
      createProject.hidden = Boolean(project) || !allowCreateProject || Boolean(fixedProject);
      choose.disabled = !project;
      choose.textContent = project ? confirmLabel : 'Selecciona un proyecto';
    };

    search.addEventListener('input', render);
    createProject.addEventListener('click', async () => {
      const name = await askText({ title: 'Nuevo proyecto', label: 'Nombre', confirmLabel: 'Crear proyecto' });
      if (!name) return;
      const response = await window.api.freeframe.createProject(name, 'team');
      if (!response || !response.ok) { error.textContent = response?.error || 'No se pudo crear el proyecto.'; error.hidden = false; return; }
      projects.push(response.data as LocationProject);
      await enterProject(response.data as LocationProject);
    });
    createFolder.addEventListener('click', async () => {
      const name = await askText({ title: 'Nueva carpeta', label: 'Nombre', confirmLabel: 'Crear carpeta' });
      if (!name) return;
      if (!project) return;
      const response = await window.api.freeframe.createFolder(project.id, name, folder ? folder.id : null);
      if (!response || !response.ok) { error.textContent = response?.error || 'No se pudo crear la carpeta.'; error.hidden = false; return; }
      await loadTree();
      render();
    });
    choose.addEventListener('click', () => {
      if (project) finish({ projectId: project.id, projectName: project.name, folderId: folder ? folder.id : null });
    });
    close.addEventListener('click', () => finish(null));
    cancel.addEventListener('click', () => finish(null));
    backdrop.addEventListener('click', (event) => { if (event.target === backdrop) finish(null); });
    document.addEventListener('keydown', keydown, true);
    document.body.appendChild(backdrop);

    try {
      if (fixedProject) {
        projects = [fixedProject as LocationProject];
        await enterProject(projects[0]!);
      } else {
        const response = await window.api.freeframe.projects();
        if (!response || !response.ok) throw new Error((response && response.error) || 'No se pudieron leer los proyectos.');
        projects = (response.data || []) as LocationProject[];
        render();
      }
    } catch (cause) {
      render();
      error.textContent = cause instanceof Error ? cause.message : String(cause);
      error.hidden = false;
    }
  });
}
