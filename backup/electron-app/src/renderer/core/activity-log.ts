'use strict';

import { byId, el, clear, emptyState } from './dom.js';
import type { ActivityEntry } from '../../shared/contracts/index.js';

const modal = byId('logs-modal');
const list = byId('logs-list');
const count = byId('logs-count');
const openBtn = byId('logs-btn');
const closeBtn = byId<HTMLButtonElement>('logs-close-btn');
const clearBtn = byId<HTMLButtonElement>('logs-clear-btn');
const openFileBtn = byId<HTMLButtonElement>('logs-open-file-btn');
const openUploadsBtn = byId<HTMLButtonElement>('logs-open-uploads-btn');
const filterBtns = Array.from(modal.querySelectorAll<HTMLButtonElement>('[data-log-filter]'));
let entries: ActivityEntry[] = [];
let filter: 'all' | 'error' | 'success' = 'all';

function formatTime(value?: string): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('es');
}

function buildEntry(entry: ActivityEntry): HTMLElement {
  const item = el('article', `log-entry log-${entry.level || 'info'}`);
  const head = el('div', 'log-entry-head');
  head.append(el('span', 'log-source', entry.source || 'Aplicación'), el('time', 'log-time', formatTime(entry.timestamp)));
  item.append(head, el('p', 'log-message', entry.message || 'Evento'));
  if (entry.detail) {
    const details = el('details', 'log-details');
    details.append(el('summary', null, 'Ver detalle'), el('p', 'log-detail', entry.detail));
    item.appendChild(details);
  }
  return item;
}

function visibleEntries(): ActivityEntry[] {
  if (filter === 'error') return entries.filter((entry) => ['error', 'critical', 'warning'].includes(entry.level));
  if (filter === 'success') return entries.filter((entry) => entry.level === 'success');
  return entries;
}

function render(): void {
  const visible = visibleEntries();
  clear(list);
  const errors = entries.filter((entry) => ['error', 'critical'].includes(entry.level)).length;
  count.textContent = `${entries.length} eventos · ${errors} errores`;
  if (!visible.length) {
    list.appendChild(emptyState('No hay eventos para este filtro.'));
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const entry of visible) fragment.appendChild(buildEntry(entry));
  list.appendChild(fragment);
}

async function load(): Promise<void> {
  entries = await window.api.logs.list(300);
  render();
}


function close(): void {
  modal.hidden = true;
  if (openBtn.isConnected) openBtn.focus();
}

document.addEventListener('library:go-home', close);

export function record(level: ActivityEntry['level'], source: string, message: string, detail?: string | null) {
  return window.api.logs.write({ level, source, message, ...(detail ? { detail } : {}) });
}

export function init(): void {
  openBtn.addEventListener('click', async () => {
    modal.hidden = false;
    await load();
    closeBtn.focus();
  });
  closeBtn.addEventListener('click', close);
  modal.addEventListener('click', (event) => { if (event.target === modal) close(); });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !modal.hidden) close(); });
  clearBtn.addEventListener('click', async () => { await window.api.logs.clear(); await load(); });
  openFileBtn.addEventListener('click', () => window.api.logs.openErrorFile());
  openUploadsBtn.addEventListener('click', () => window.api.publications.openReport());
  for (const button of filterBtns) {
    button.addEventListener('click', () => {
      const next = button.dataset.logFilter;
      if (next === 'all' || next === 'error' || next === 'success') filter = next;
      for (const candidate of filterBtns) candidate.classList.toggle('is-active', candidate === button);
      render();
    });
  }
  window.api.logs.onEntry((entry) => {
    entries.unshift(entry);
    if (entries.length > 300) entries.pop();
    if (!modal.hidden) render();
  });
}
