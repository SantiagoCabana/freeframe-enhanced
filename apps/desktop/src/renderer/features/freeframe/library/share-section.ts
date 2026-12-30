/**
 * Seccion de enlaces compartidos del detalle.
 */

import type { AssetSummary, ShareOptions } from '../../../../shared/contracts/index.js';
import { clear, el } from '../../../core/dom.js';
import { icon, labeledIcon } from '../../../core/icons.js';
import { confirmDialog } from '../../../core/prompt-dialog.js';
import { pickActiveShare } from '../uploads-model.js';
import { createShare, reportError } from './actions.js';
import { shareWebUrl } from './urls.js';

// --- Detalle de un video ----------------------------------------------------

/**
 * Etiquetas de privacidad de un enlace.
 *
 * Se leen de `visibility` y `has_password` porque son los dos campos que el
 * backend devuelve siempre; la contraseña en si nunca viaja al listado.
 */
export function buildShareSection(asset: AssetSummary, reload: () => void | Promise<void>): HTMLElement {
  const box = el('div', 'detail-share');
  const heading = (): HTMLElement => {
    const node = el('div', 'detail-share-heading');
    node.appendChild(el('h3', 'detail-section-title', 'Enlace para compartir'));
    return node;
  };
  box.appendChild(heading());
  box.appendChild(el('p', 'detail-share-hint', 'Buscando enlaces…'));

  window.api.freeframe.assetShares(asset.id).then((response) => {
    // El detalle pudo cambiar mientras se pedian los enlaces.
    if (!box.isConnected) return;
    clear(box);
    box.appendChild(heading());

    if (!response || !response.ok) {
      box.appendChild(el('p', 'detail-share-hint',
        (response && response.error) || 'No se pudieron leer los enlaces.'));
      return;
    }

    const share = pickActiveShare(response.data);

    if (!share) {
      box.appendChild(el('p', 'detail-share-hint',
        'Este video todavía no tiene un enlace público.'));
      const generate = el('button', 'mini-btn mini-primary');
      generate.type = 'button';
      generate.appendChild(labeledIcon('link', 'Generar enlace'));
      generate.addEventListener('click', () => createShare('asset', asset.id, asset.name, reload));
      box.appendChild(generate);
      return;
    }

    const url = shareWebUrl(share.token);
    if (!url) return;

    const form = document.createElement('form');
    form.className = 'detail-share-form';
    form.addEventListener('submit', (event) => event.preventDefault());
    const row = el('div', 'detail-share-row');
    const field = document.createElement('input');
    field.className = 'detail-share-url';
    field.type = 'text';
    field.readOnly = true;
    field.value = url;
    field.setAttribute('aria-label', 'Enlace público del video');
    field.addEventListener('focus', () => field.select());
    row.appendChild(field);

    const copyBtn = el('button', 'mini-btn detail-copy-btn');
    copyBtn.type = 'button';
    const renderCopyButton = (copied = false): void => {
      copyBtn.replaceChildren(icon('copy', 'menu-icon'), document.createTextNode(copied ? 'Copiado' : 'Copiar'));
    };
    renderCopyButton();
    copyBtn.addEventListener('click', async () => {
      copyBtn.disabled = true;
      await window.api.freeframe.copyText(url);
      renderCopyButton(true);
      setTimeout(() => {
        renderCopyButton();
        copyBtn.disabled = false;
      }, 1600);
    });
    row.appendChild(copyBtn);

    const openBtn = el('button', 'mini-btn', 'Abrir');
    openBtn.type = 'button';
    openBtn.addEventListener('click', () => window.api.freeframe.openRemote(url));
    row.appendChild(openBtn);

    form.appendChild(row);

    const controls = el('div', 'detail-share-controls');
    const shareField = (label: string, control: HTMLInputElement | HTMLSelectElement, wide = false): HTMLLabelElement => {
      const node = el('label', wide ? 'share-field is-wide' : 'share-field');
      node.append(el('span', null, label), control);
      return node;
    };
    const title = document.createElement('input');
    title.type = 'text'; title.value = share.title || asset.name; title.maxLength = 128;
    title.setAttribute('aria-label', 'Título del enlace');
    const permission = document.createElement('select');
    permission.setAttribute('aria-label', 'Permiso del enlace');
    permission.append(new Option('Solo ver', 'view'), new Option('Comentar', 'comment'), new Option('Revisar y aprobar', 'approve'));
    permission.value = share.permission || 'view';
    const visibility = document.createElement('select');
    visibility.setAttribute('aria-label', 'Visibilidad del enlace');
    visibility.append(new Option('Público', 'public'), new Option('Solo FreeFrame', 'secure'));
    visibility.value = share.visibility || 'public';
    const password = document.createElement('input');
    password.type = 'password'; password.placeholder = share.has_password ? 'Contraseña configurada' : 'Sin contraseña';
    password.setAttribute('aria-label', 'Contraseña del enlace');
    const expires = document.createElement('input'); expires.type = 'datetime-local'; expires.setAttribute('aria-label', 'Vencimiento del enlace');
    if (share.expires_at) {
      const date = new Date(share.expires_at);
      if (!Number.isNaN(date.getTime())) expires.value = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    }
    const toggle = (label: string, checked: boolean): HTMLLabelElement => {
      const node = el('label', 'detail-share-toggle');
      const input = document.createElement('input'); input.type = 'checkbox'; input.checked = checked;
      const control = el('span', 'detail-share-switch');
      control.setAttribute('aria-hidden', 'true');
      node.append(el('span', 'detail-share-toggle-label', label), input, control); return node;
    };
    const download = toggle('Permitir descarga', Boolean(share.allow_download));
    const versions = toggle('Mostrar versiones', share.show_versions !== false);
    const watermark = toggle('Mostrar marca de agua', Boolean(share.show_watermark));
    controls.append(
      shareField('Título', title, true),
      shareField('Permiso', permission),
      shareField('Visibilidad', visibility),
      shareField('Contraseña', password),
      shareField('Vencimiento', expires)
    );
    const options = el('div', 'detail-share-options');
    options.append(download, versions, watermark);
    form.append(controls, options);

    const actions = el('div', 'detail-share-form-actions');
    const save = el('button', 'mini-btn mini-primary', 'Guardar'); save.type = 'button';
    save.addEventListener('click', async () => {
      save.disabled = true;
      const changes: ShareOptions = {
        title: title.value.trim() || asset.name,
        permission: permission.value as NonNullable<ShareOptions['permission']>,
        visibility: visibility.value as NonNullable<ShareOptions['visibility']>,
        allow_download: download.querySelector<HTMLInputElement>('input')?.checked === true,
        show_versions: versions.querySelector<HTMLInputElement>('input')?.checked === true,
        show_watermark: watermark.querySelector<HTMLInputElement>('input')?.checked === true,
        expires_at: expires.value ? new Date(expires.value).toISOString() : null
      };
      if (password.value) changes.password = password.value;
      const saved = await window.api.freeframe.updateShare(share.token, changes);
      save.disabled = false;
      if (!saved.ok) reportError(saved.error); else await reload();
    });
    const remove = el('button', 'mini-btn danger-btn', 'Eliminar enlace'); remove.type = 'button';
    remove.addEventListener('click', async () => {
      const confirmed = await confirmDialog({ title: '¿Eliminar el enlace público?', message: 'El video dejará de estar disponible mediante este enlace. Podrás generar otro manualmente.', confirmLabel: 'Eliminar enlace', danger: true });
      if (!confirmed) return;
      const deleted = await window.api.freeframe.deleteShare(share.token);
      if (!deleted.ok) reportError(deleted.error);
      else {
        await window.api.preferences.set(`freeframe.shareSuppressed:${asset.id}`, true);
        await reload();
      }
    });
    actions.append(save, remove);
    form.appendChild(actions);
    box.appendChild(form);
  });

  return box;
}
