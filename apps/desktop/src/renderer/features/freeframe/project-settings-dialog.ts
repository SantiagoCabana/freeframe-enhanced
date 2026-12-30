'use strict';

import type { ProjectChanges, ProjectDetails, ProjectSummary } from '../../../shared/contracts/index.js';
import { el } from '../../core/dom.js';
import { icon } from '../../core/icons.js';

export interface ProjectSettingsResult {
  /** Ultimo estado conocido del proyecto si algo cambio (datos o portada). */
  details: ProjectDetails | null;
  /** El usuario pidio eliminar el proyecto: la confirmacion la hace quien abrio. */
  trash: boolean;
}

const MAX_NAME = 255;
const MAX_DESCRIPTION = 2000;

function errorText(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error) return error;
  return error instanceof Error ? error.message : fallback;
}

/**
 * Configuracion del proyecto: nombre, descripcion, visibilidad y portada, y
 * la salida hacia la Papelera.
 *
 * Quien no es dueno (los administradores lo son de todos los proyectos) ve la
 * misma ventana con todo deshabilitado: asi sabe que existe y por que no puede
 * tocarla, en vez de buscar una opcion que no aparece.
 */
export function openProjectSettings(project: ProjectSummary): Promise<ProjectSettingsResult> {
  return new Promise<ProjectSettingsResult>((resolve) => {
    let details: ProjectDetails | null = null;
    let changed = false;
    let busy = false;

    const backdrop = el('div', 'modal-backdrop');
    backdrop.id = 'project-settings-modal';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-labelledby', 'project-settings-title');

    const dialog = el('section', 'project-settings-dialog');
    const header = el('header', 'prompt-header');
    const heading = el('div');
    const title = el('h2', null, 'Configuración del proyecto');
    title.id = 'project-settings-title';
    heading.append(title, el('p', null, project.name));
    const close = el('button', 'icon-btn', '✕');
    close.type = 'button';
    close.setAttribute('aria-label', 'Cerrar');
    header.append(heading, close);

    const body = el('div', 'project-settings-body');
    const loading = el('p', 'project-settings-loading', 'Cargando…');
    body.appendChild(loading);

    const footer = el('footer', 'prompt-footer');
    const cancel = el('button', 'mini-btn', 'Cancelar');
    cancel.type = 'button';
    const save = el('button', 'mini-btn settings-save', 'Guardar');
    save.type = 'button';
    save.id = 'project-settings-save';
    save.disabled = true;
    footer.append(cancel, save);
    dialog.append(header, body, footer);
    backdrop.appendChild(dialog);

    const finish = (trash: boolean): void => {
      document.removeEventListener('keydown', keydown, true);
      backdrop.remove();
      resolve({ details: changed ? details : null, trash });
    };
    const keydown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) finish(false);
    };
    close.addEventListener('click', () => { if (!busy) finish(false); });
    cancel.addEventListener('click', () => { if (!busy) finish(false); });
    backdrop.addEventListener('click', (event) => { if (event.target === backdrop && !busy) finish(false); });

    const render = (loaded: ProjectDetails): void => {
      details = loaded;
      const canEdit = loaded.role === 'owner';
      body.replaceChildren();

      if (!canEdit) {
        body.appendChild(el('p', 'project-settings-locked',
          'Solo el dueño del proyecto o un administrador puede cambiar esta configuración.'));
      }

      // --- Portada -------------------------------------------------------
      const posterBlock = el('div', 'project-settings-poster');
      const frame = el('div', 'project-settings-poster-frame');
      const paintPoster = (): void => {
        frame.replaceChildren();
        if (details?.posterUrl) {
          const img = el('img');
          img.src = details.posterUrl;
          img.alt = 'Portada del proyecto';
          frame.appendChild(img);
        } else {
          frame.appendChild(icon('folder', 'project-settings-poster-empty'));
        }
        removePoster.hidden = !details?.posterUrl;
      };
      const posterSide = el('div', 'project-settings-poster-side');
      posterSide.appendChild(el('span', 'project-settings-label', 'Portada'));
      posterSide.appendChild(el('p', 'project-settings-hint', 'JPG, PNG, WebP o GIF de hasta 10 MB.'));
      const posterActions = el('div', 'project-settings-poster-actions');
      const changePoster = el('button', 'mini-btn', 'Cambiar portada');
      changePoster.type = 'button';
      changePoster.id = 'project-settings-poster';
      const removePoster = el('button', 'mini-btn', 'Quitar');
      removePoster.type = 'button';
      posterActions.append(changePoster, removePoster);
      posterSide.appendChild(posterActions);
      posterBlock.append(frame, posterSide);

      // --- Datos ---------------------------------------------------------
      const nameField = el('label', 'field');
      nameField.appendChild(el('span', null, 'Nombre'));
      const nameInput = el('input');
      nameInput.type = 'text';
      nameInput.id = 'project-settings-name';
      nameInput.maxLength = MAX_NAME;
      nameInput.value = loaded.name;
      nameField.appendChild(nameInput);

      const descriptionField = el('label', 'field');
      descriptionField.appendChild(el('span', null, 'Descripción'));
      const descriptionInput = el('textarea');
      descriptionInput.id = 'project-settings-description';
      descriptionInput.rows = 3;
      descriptionInput.maxLength = MAX_DESCRIPTION;
      descriptionInput.placeholder = 'Opcional';
      descriptionInput.value = loaded.description || '';
      descriptionField.appendChild(descriptionInput);

      const visibility = el('label', 'project-settings-toggle');
      const publicInput = el('input');
      publicInput.type = 'checkbox';
      publicInput.id = 'project-settings-public';
      publicInput.checked = loaded.isPublic;
      const visibilityText = el('span');
      visibilityText.append(
        el('strong', null, 'Proyecto público'),
        el('small', null, 'Cualquier usuario de FreeFrame podrá verlo. Si está apagado, solo lo ven sus miembros.')
      );
      visibility.append(publicInput, visibilityText);

      const error = el('p', 'form-error');
      error.hidden = true;
      error.setAttribute('role', 'alert');

      // --- Eliminar ------------------------------------------------------
      const danger = el('div', 'project-settings-danger');
      const dangerText = el('div');
      dangerText.append(
        el('strong', null, 'Eliminar proyecto'),
        el('small', null, 'Se mueve a la Papelera con todo su contenido. Podrás restaurarlo desde allí.')
      );
      const trash = el('button', 'mini-btn btn-danger', 'Eliminar proyecto');
      trash.type = 'button';
      trash.id = 'project-settings-trash';
      danger.append(dangerText, trash);

      body.append(posterBlock, nameField, descriptionField, visibility, error, danger);

      for (const control of [changePoster, removePoster, nameInput, descriptionInput, publicInput, trash]) {
        control.disabled = !canEdit;
      }

      const pending = (): ProjectChanges => {
        const current = details!;
        const changes: ProjectChanges = {};
        const name = nameInput.value.trim();
        const description = descriptionInput.value.trim();
        if (name !== current.name) changes.name = name;
        if (description !== (current.description || '')) changes.description = description || null;
        if (publicInput.checked !== current.isPublic) changes.isPublic = publicInput.checked;
        return changes;
      };
      const refreshSave = (): void => {
        save.disabled = !canEdit || busy || Object.keys(pending()).length === 0;
      };
      const showError = (message: string | null): void => {
        error.textContent = message || '';
        error.hidden = !message;
      };
      const setBusy = (value: boolean, label?: string): void => {
        busy = value;
        for (const control of [changePoster, removePoster, nameInput, descriptionInput, publicInput, trash, cancel, close]) {
          control.disabled = value || (!canEdit && control !== cancel && control !== close);
        }
        save.textContent = value && label ? label : 'Guardar';
        refreshSave();
      };

      for (const input of [nameInput, descriptionInput]) input.addEventListener('input', () => { showError(null); refreshSave(); });
      publicInput.addEventListener('change', refreshSave);

      changePoster.addEventListener('click', async () => {
        showError(null);
        let filePath: string | null;
        try { filePath = await window.api.files.pickImage(); }
        catch (caught) { showError(errorText(caught, 'No se pudo abrir el selector de imágenes.')); return; }
        if (!filePath || !details) return;
        changePoster.textContent = 'Subiendo…';
        setBusy(true);
        const response = await window.api.freeframe.uploadProjectPoster(details.id, filePath);
        changePoster.textContent = 'Cambiar portada';
        setBusy(false);
        if (!response.ok || !response.data) { showError(errorText(response.error, 'No se pudo subir la portada.')); return; }
        details = { ...response.data, role: response.data.role ?? details.role };
        changed = true;
        paintPoster();
      });

      removePoster.addEventListener('click', async () => {
        if (!details) return;
        showError(null);
        setBusy(true);
        const response = await window.api.freeframe.removeProjectPoster(details.id);
        setBusy(false);
        if (!response.ok) { showError(errorText(response.error, 'No se pudo quitar la portada.')); return; }
        details = { ...details, posterUrl: null };
        changed = true;
        paintPoster();
      });

      save.addEventListener('click', async () => {
        if (!details || save.disabled) return;
        const changes = pending();
        if (changes.name !== undefined && !changes.name) {
          showError('El nombre del proyecto no puede quedar vacío.');
          nameInput.focus();
          return;
        }
        showError(null);
        setBusy(true, 'Guardando…');
        const response = await window.api.freeframe.updateProject(details.id, changes);
        setBusy(false);
        if (!response.ok || !response.data) { showError(errorText(response.error, 'No se pudieron guardar los cambios.')); return; }
        details = { ...response.data, role: response.data.role ?? details.role };
        changed = true;
        finish(false);
      });

      trash.addEventListener('click', () => { if (!busy) finish(true); });

      paintPoster();
      refreshSave();
      if (canEdit) nameInput.focus();
      else cancel.focus();
    };

    document.addEventListener('keydown', keydown, true);
    document.body.appendChild(backdrop);

    void window.api.freeframe.project(project.id).then((response) => {
      if (!backdrop.isConnected) return;
      if (!response.ok || !response.data) {
        loading.textContent = errorText(response.error, 'No se pudo cargar la configuración del proyecto.');
        loading.classList.add('form-error');
        return;
      }
      render(response.data);
    });
  });
}
