/**
 * Espacio usado por toda la instancia, al pie de la barra lateral.
 *
 * Vive dentro de la barra: cuando se contrae, desaparece con ella.
 */

import type { StorageUsage } from '../../../../shared/contracts/index.js';
import { formatSize } from '../../../core/format.js';
import { storageBar, storageFill, storageNode, storageValue } from './dom-refs.js';

const MIN_INTERVAL_MS = 60_000;

let lastReadAt = 0;
let revision = 0;
let pending: Promise<void> | null = null;

/** Nivel del medidor, igual que la web: aviso al 80 % y critico al 90 %. */
export function storageLevel(usage: StorageUsage): { pct: number; level: 'ok' | 'warn' | 'critical' } | null {
  if (usage.limitBytes <= 0) return null;
  const pct = Math.min(100, (usage.usedBytes / usage.limitBytes) * 100);
  return { pct, level: pct >= 90 ? 'critical' : pct >= 80 ? 'warn' : 'ok' };
}

function render(usage: StorageUsage): void {
  const used = formatSize(usage.usedBytes) || '0 MB';
  const meter = storageLevel(usage);
  storageValue.textContent = meter ? `${used} de ${formatSize(usage.limitBytes)}` : used;
  storageBar.hidden = !meter;
  storageNode.classList.remove('is-warn', 'is-critical');
  if (meter) {
    storageFill.style.width = `${meter.pct.toFixed(1)}%`;
    if (meter.level !== 'ok') storageNode.classList.add(`is-${meter.level}`);
    storageBar.setAttribute('aria-valuenow', String(Math.round(meter.pct)));
  }
  storageNode.hidden = false;
}

/** Vuelve a leer el uso; sin `force` no consulta mas de una vez por minuto. */
export function refreshStorage({ force = false }: { force?: boolean } = {}): Promise<void> {
  if (!force && (pending || Date.now() - lastReadAt < MIN_INTERVAL_MS)) return pending || Promise.resolve();
  const current = ++revision;
  lastReadAt = Date.now();
  const request = window.api.freeframe.storageUsage().then((response) => {
    if (current !== revision) return;
    if (response && response.ok && response.data) render(response.data);
    else storageNode.hidden = true;
  }).catch(() => {
    if (current === revision) storageNode.hidden = true;
  }).finally(() => {
    if (pending === request) pending = null;
  });
  pending = request;
  return request;
}

/** Al cerrar sesion: se oculta y la proxima sesion lee de nuevo. */
export function resetStorage(): void {
  revision++;
  lastReadAt = 0;
  pending = null;
  storageNode.hidden = true;
}
