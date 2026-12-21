'use strict';

import { byId } from '../../core/dom.js';
import type { IpcResult, ShareOptions } from '../../../shared/contracts/index.js';

const modal = byId('share-modal');
const form = byId<HTMLFormElement>('share-form');
const closeBtn = byId<HTMLButtonElement>('share-close');
const cancelBtn = byId<HTMLButtonElement>('share-cancel');
const saveBtn = byId<HTMLButtonElement>('share-save');
const targetNode = byId('share-target');
const errorNode = byId('share-error');
const fields = {
  title: byId<HTMLInputElement>('share-name'),
  description: byId<HTMLTextAreaElement>('share-description'),
  permission: byId<HTMLSelectElement>('share-permission'),
  visibility: byId<HTMLSelectElement>('share-visibility'),
  password: byId<HTMLInputElement>('share-password'),
  expiresAt: byId<HTMLInputElement>('share-expires'),
  allowDownload: byId<HTMLInputElement>('share-download'),
  showVersions: byId<HTMLInputElement>('share-versions'),
  showWatermark: byId<HTMLInputElement>('share-watermark')
};

type ShareValues = Partial<ShareOptions> & {
  password_value?: string | null;
  expires_at?: string | null;
  allow_download?: boolean;
  show_versions?: boolean;
  show_watermark?: boolean;
};
type ShareSubmit = (values: Record<string, unknown>) => Promise<IpcResult<unknown>>;
let operation: ShareSubmit | null = null;

function toLocalDate(value?: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const shifted = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return shifted.toISOString().slice(0, 16);
}

function close(): void {
  modal.hidden = true;
  operation = null;
  errorNode.hidden = true;
}

export function openShareDialog({ targetName, values = {}, submit, editing = false }: {
  targetName: string;
  values?: ShareValues;
  submit: ShareSubmit;
  editing?: boolean;
}): void {
  operation = submit;
  targetNode.textContent = targetName || '';
  fields.title.value = values.title || targetName || '';
  fields.description.value = values.description || '';
  fields.permission.value = values.permission || 'view';
  fields.visibility.value = values.visibility || 'public';
  fields.password.value = values.password_value || '';
  fields.expiresAt.value = toLocalDate(values.expires_at);
  fields.allowDownload.checked = Boolean(values.allow_download);
  fields.showVersions.checked = values.show_versions !== false;
  fields.showWatermark.checked = Boolean(values.show_watermark);
  saveBtn.textContent = editing ? 'Guardar cambios' : 'Crear enlace';
  errorNode.hidden = true;
  modal.hidden = false;
  fields.title.focus();
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!operation) return;
  saveBtn.disabled = true;
  errorNode.hidden = true;
  try {
    const expires = fields.expiresAt.value
      ? new Date(fields.expiresAt.value).toISOString()
      : null;
    const result = await operation({
      title: fields.title.value.trim(),
      description: fields.description.value.trim() || null,
      permission: fields.permission.value,
      visibility: fields.visibility.value,
      password: fields.password.value || null,
      expires_at: expires,
      allow_download: fields.allowDownload.checked,
      show_versions: fields.showVersions.checked,
      show_watermark: fields.showWatermark.checked
    });
    if (!result || !result.ok) throw new Error((result && result.error) || 'No se pudo guardar el enlace.');
    close();
  } catch (error) {
    errorNode.textContent = error instanceof Error ? error.message : String(error);
    errorNode.hidden = false;
  } finally {
    saveBtn.disabled = false;
  }
});

closeBtn.addEventListener('click', close);
cancelBtn.addEventListener('click', close);
modal.addEventListener('click', (event) => { if (event.target === modal) close(); });
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !modal.hidden) close();
});
