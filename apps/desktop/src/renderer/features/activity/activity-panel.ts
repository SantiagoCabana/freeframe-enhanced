'use strict';

import { byId, el } from '../../core/dom.js';
import { formatEta } from '../../core/format.js';
import { icon } from '../../core/icons.js';
import { confirmDialog } from '../../core/prompt-dialog.js';
import type { ConversionJobSnapshot } from '../../../shared/contracts/index.js';
import type { DownloadSnapshot } from '../../../shared/contracts/downloads.js';
import {
  cancelPublication,
  cancelAllPublications,
  onPublicationQueue,
  pausePublication,
  resumeAllPublications,
  resumePublication,
  retryPublication,
  type PublicationJob,
  type PublicationPhase
} from '../../core/publication-queue.js';

const panel = byId<HTMLElement>('activity-panel');
const toggle = byId<HTMLButtonElement>('activity-toggle');
const title = byId<HTMLElement>('activity-title');
const list = byId<HTMLElement>('activity-list');
const clearBtn = byId<HTMLButtonElement>('activity-clear');
const cancelAllBtn = byId<HTMLButtonElement>('activity-cancel-all');
const resumeAllBtn = byId<HTMLButtonElement>('activity-resume-all');
const terminal = new Set<PublicationPhase>(['done', 'error', 'cancelled']);
let expanded = false;
let hiddenJobs = new Set<string>();
let latest: readonly PublicationJob[] = [];
// Las filas dibujadas, incluidas las que no vienen de la cola de publicaciones.
let shown: readonly PublicationJob[] = [];
let activeConversions: readonly ConversionJobSnapshot[] = [];
let downloads: readonly DownloadSnapshot[] = [];
let cancellingAll = false;
let resumingAll = false;
let followedActiveId: string | null = null;
let followOnNextRender = false;
const rowNodes = new Map<string, ActivityRowNodes>();
const pendingActions = new Set<string>();

interface ActivityRowNodes {
  row: HTMLElement;
  name: HTMLElement;
  state: HTMLElement;
  primary: HTMLButtonElement;
  cancel: HTMLButtonElement;
  bar: HTMLElement;
  fill: HTMLElement;
  error: HTMLElement;
}

const labels: Record<PublicationPhase, string> = {
  queued: 'En cola', paused: 'Pausado', converting: 'Convirtiendo', uploading: 'Subiendo',
  done: 'Completado', error: 'Error', cancelled: 'Cancelado'
};

// La descarga comparte la cola, pero no el vocabulario: aquí nada se sube.
const DOWNLOAD_PREFIX = 'download:';
const downloadLabels: Record<DownloadSnapshot['phase'], string> = {
  queued: 'En cola', downloading: 'Descargando', assembling: 'Preparando el MP4',
  checking: 'Comprobando el MP4', done: 'Video descargado', cancelled: 'Descarga cancelada', error: 'Error'
};
const downloadPhases: Record<DownloadSnapshot['phase'], PublicationPhase> = {
  queued: 'queued', downloading: 'uploading', assembling: 'converting', checking: 'converting',
  done: 'done', cancelled: 'cancelled', error: 'error'
};
/** La fase propia de cada descarga, para etiquetar su fila sin perder el detalle. */
const downloadPhaseById = new Map<string, DownloadSnapshot['phase']>();

/** Cada descarga se presenta como una fila más de la cola. */
function downloadRow(job: DownloadSnapshot): PublicationJob {
  return {
    id: `${DOWNLOAD_PREFIX}${job.id}`,
    label: job.label,
    phase: downloadPhases[job.phase],
    options: {},
    // Una descarga que espera turno no tiene avance que mostrar todavía.
    percent: job.phase === 'queued' ? null : job.percent,
    etaSec: null,
    ...(job.error ? { error: job.error } : {})
  };
}

function control(className: string): HTMLButtonElement {
  const button = el('button', `activity-icon-btn ${className}`);
  button.type = 'button';
  return button;
}

function createJobRow(job: PublicationJob): ActivityRowNodes {
  const row = el('article', `activity-job activity-${job.phase}`);
  row.dataset.jobId = job.id;
  const head = el('div', 'activity-job-head');
  const copy = el('div', 'activity-job-copy');
  const name = el('strong', 'activity-job-name', job.label);
  const state = el('span', 'activity-job-state');
  copy.append(name, state);
  const controls = el('div', 'activity-job-actions');
  const primary = control('activity-control-outline');
  const cancel = control('activity-control-destructive');
  controls.append(primary, cancel);
  head.append(copy, controls);
  row.appendChild(head);
  const bar = el('div', 'activity-progress');
  const fill = el('div', 'activity-progress-fill');
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  bar.appendChild(fill);
  const error = el('p', 'activity-job-error');
  row.append(bar, error);
  const nodes = { row, name, state, primary, cancel, bar, fill, error };
  updateJobRow(nodes, job);
  return nodes;
}

const ACTION_LABELS = {
  pause: { verb: 'Pausar', iconName: 'pause' },
  resume: { verb: 'Reanudar', iconName: 'play' },
  retry: { verb: 'Reintentar', iconName: 'refresh' },
  cancel: { verb: 'Cancelar', iconName: 'close' }
} as const;

type JobAction = keyof typeof ACTION_LABELS;

function configureAction(button: HTMLButtonElement, job: PublicationJob,
  action: JobAction | null): void {
  button.hidden = action === null;
  if (!action) {
    delete button.dataset.activityAction;
    return;
  }
  const { verb, iconName } = ACTION_LABELS[action];
  button.dataset.activityAction = action;
  button.title = `${verb} ${job.label}`;
  button.setAttribute('aria-label', button.title);
  if (button.dataset.icon !== iconName) {
    button.dataset.icon = iconName;
    button.replaceChildren(icon(iconName));
  }
  button.disabled = pendingActions.has(`${job.id}:${action}`);
}

function updateJobRow(nodes: ActivityRowNodes, job: PublicationJob): void {
  const recoveredConversion = job.id.startsWith('conversion:');
  const download = job.id.startsWith(DOWNLOAD_PREFIX);
  nodes.row.className = `activity-job activity-${job.phase}`;
  nodes.name.textContent = job.label;
  nodes.name.title = job.filePath || job.label;
  const percent = typeof job.percent === 'number' ? ` ${Math.round(job.percent)}%` : '';
  nodes.state.replaceChildren();
  // Sin red la subida no falla: espera y reintenta sola. Se dice asi, en vez
  // de dejar un porcentaje congelado que parece un cuelgue.
  const reconnecting = Boolean(job.reconnecting) && job.phase === 'uploading';
  // La subida estima su tiempo con la velocidad de los ultimos segundos; sin
  // red no hay velocidad que medir, asi que no se promete ningun tiempo.
  const timed = job.phase === 'converting' || (job.phase === 'uploading' && !reconnecting);
  const remaining = timed && !download ? formatEta(job.etaSec ?? null) : '';
  const eta = remaining ? `faltan ${remaining}` : '';
  nodes.row.classList.toggle('activity-reconnecting', reconnecting);
  if (reconnecting
    || (['queued', 'converting', 'uploading'].includes(job.phase) && typeof job.percent !== 'number')) {
    nodes.state.appendChild(el('span', 'button-spinner'));
  }
  const ownPhase = download ? downloadPhaseById.get(job.id) : undefined;
  const phaseText = ownPhase ? downloadLabels[ownPhase] : labels[job.phase];
  nodes.state.appendChild(document.createTextNode(reconnecting
    ? `Reconectando…${percent}`
    : `${phaseText}${percent}${eta ? ` · ${eta}` : ''}`));
  nodes.state.title = reconnecting
    ? 'Se perdió la conexión. La subida continuará sola cuando vuelva.'
    : '';
  // Una fila en error se quedaba sin ningun boton: el trabajo estaba ahi, con
  // su mensaje, y la unica salida era limpiar la cola y volver a empezar de
  // cero. Reintentar retoma el mismo trabajo sin reconvertir ni reenviar lo
  // que ya llego al servidor.
  // Una descarga solo se puede cancelar: no hay pausa ni reintento que retome el MP4.
  const primary: JobAction | null = download
    ? null
    : job.phase === 'paused'
      ? 'resume'
      : job.phase === 'error' && !recoveredConversion
        ? 'retry'
        : !recoveredConversion && (job.phase === 'queued' || job.phase === 'uploading') ? 'pause' : null;
  configureAction(nodes.primary, job, primary);
  configureAction(nodes.cancel, job, terminal.has(job.phase) ? null : 'cancel');
  const showProgress = typeof job.percent === 'number' && !terminal.has(job.phase);
  nodes.bar.hidden = !showProgress;
  if (showProgress) {
    const progress = Math.max(0, Math.min(100, job.percent!));
    nodes.bar.setAttribute('aria-label', `Progreso de ${job.label}`);
    nodes.bar.setAttribute('aria-valuenow', String(Math.round(progress)));
    nodes.fill.style.width = `${progress}%`;
  }
  nodes.error.hidden = !job.error;
  nodes.error.textContent = job.error || '';
}

function reconcileJobs(visible: PublicationJob[]): void {
  const desired = [...visible].reverse();
  const desiredIds = new Set(desired.map((job) => job.id));
  for (const [id, nodes] of rowNodes) {
    if (desiredIds.has(id)) continue;
    nodes.row.remove();
    rowNodes.delete(id);
  }
  desired.forEach((job, index) => {
    let nodes = rowNodes.get(job.id);
    if (!nodes) {
      nodes = createJobRow(job);
      rowNodes.set(job.id, nodes);
    } else {
      updateJobRow(nodes, job);
    }
    const current = list.children.item(index);
    if (current !== nodes.row) list.insertBefore(nodes.row, current);
  });
}

function render(jobs: readonly PublicationJob[]): void {
  latest = jobs;
  const represented = new Set(jobs.map((job) => job.filePath).filter(Boolean));
  const recovered: PublicationJob[] = activeConversions
    .filter((job) => !represented.has(job.file))
    .map((job) => ({
      id: `conversion:${job.file}`,
      label: job.file.split(/[\\/]/).pop() || job.file,
      phase: 'converting',
      filePath: job.file,
      ...(job.videoId !== null ? { videoId: job.videoId } : {}),
      options: {},
      percent: job.percent,
      etaSec: job.etaSec
    }));
  downloadPhaseById.clear();
  const download = downloads.map((job) => {
    const row = downloadRow(job);
    downloadPhaseById.set(row.id, job.phase);
    return row;
  });
  const visible = [...jobs, ...recovered, ...download].filter((job) => !hiddenJobs.has(job.id));
  const active = visible.filter((job) => !terminal.has(job.phase));
  if (!visible.length) {
    panel.hidden = true;
    shown = [];
    reconcileJobs([]);
    return;
  }
  panel.hidden = false;
  // El título describe lo que se está viendo: bajar y subir no son lo mismo.
  const downloadRows = visible.filter((job) => job.id.startsWith(DOWNLOAD_PREFIX)).length;
  title.textContent = downloadRows === 0
    ? 'Cola de subidas a FreeFrame'
    : downloadRows === visible.length ? 'Descargas desde FreeFrame' : 'Cola de FreeFrame';
  toggle.setAttribute('aria-expanded', String(expanded));
  toggle.classList.toggle('is-expanded', expanded);
  toggle.replaceChildren(icon('chevron-up'));
  toggle.setAttribute('aria-label', expanded ? 'Ocultar cola' : 'Mostrar cola');
  list.hidden = !expanded;
  clearBtn.hidden = !expanded || !visible.some((job) => terminal.has(job.phase));
  cancelAllBtn.hidden = !expanded || active.length === 0;
  const paused = active.filter((job) => job.phase === 'paused');
  resumeAllBtn.hidden = !expanded || paused.length === 0;
  cancelAllBtn.disabled = cancellingAll || resumingAll;
  resumeAllBtn.disabled = cancellingAll || resumingAll;
  cancelAllBtn.replaceChildren();
  if (cancellingAll) cancelAllBtn.append(el('span', 'button-spinner'), document.createTextNode('Cancelando…'));
  else cancelAllBtn.append(icon('close'), document.createTextNode('Cancelar todo'));
  resumeAllBtn.replaceChildren();
  if (resumingAll) resumeAllBtn.append(el('span', 'button-spinner'), document.createTextNode('Reanudando…'));
  else resumeAllBtn.append(icon('play'), document.createTextNode('Reanudar'));
  shown = visible;
  reconcileJobs(visible);

  const currentActive = visible.find((job) => job.phase === 'converting' || job.phase === 'uploading');
  const shouldFollow = expanded && currentActive && (followOnNextRender || currentActive.id !== followedActiveId);
  followedActiveId = currentActive?.id || null;
  followOnNextRender = false;
  if (shouldFollow) queueMicrotask(() => {
    const row = [...list.querySelectorAll<HTMLElement>('.activity-job')]
      .find((item) => item.dataset.jobId === currentActive.id);
    if (!row || list.hidden) return;
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  });
}

/** Cancelar una descarga descarta el MP4 a medias, así que se confirma antes. */
async function cancelDownloadRow(rowId: string, label: string): Promise<void> {
  const downloadId = rowId.slice(DOWNLOAD_PREFIX.length);
  const waiting = downloadPhaseById.get(rowId) === 'queued';
  const confirmed = await confirmDialog({
    title: waiting ? '¿Quitar de la cola?' : '¿Cancelar la descarga?',
    message: waiting
      ? `"${label}" saldrá de la cola y no se descargará.`
      : `Se detendrá la descarga de "${label}" y no se guardará el video.`,
    confirmLabel: waiting ? 'Quitar de la cola' : 'Cancelar descarga',
    cancelLabel: waiting ? 'Dejarlo en la cola' : 'Seguir descargando',
    danger: true
  });
  if (!confirmed) return;
  await window.api.freeframe.downloadCancel(downloadId);
}

export function init(): void {
  const applyJobAction = async (job: PublicationJob, action: string): Promise<void> => {
    if (action === 'pause') await pausePublication(job.id);
    else if (action === 'resume') await resumePublication(job.id);
    else if (action === 'retry') await retryPublication(job.id);
    else if (job.id.startsWith(DOWNLOAD_PREFIX)) await cancelDownloadRow(job.id, job.label);
    else if (job.id.startsWith('conversion:') && job.filePath) await window.api.convert.cancel(job.filePath);
    else await cancelPublication(job.id);
  };
  list.addEventListener('click', (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-activity-action]');
    const row = button?.closest<HTMLElement>('.activity-job');
    const action = button?.dataset.activityAction;
    const job = shown.find((item) => item.id === row?.dataset.jobId);
    if (!button || !job || !action || button.disabled) return;
    const key = `${job.id}:${action}`;
    pendingActions.add(key);
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    void applyJobAction(job, action).finally(() => {
      pendingActions.delete(key);
      button.removeAttribute('aria-busy');
      render(latest);
    });
  });
  toggle.addEventListener('click', () => {
    expanded = !expanded;
    if (expanded) followOnNextRender = true;
    render(latest);
  });
  clearBtn.addEventListener('click', () => {
    hiddenJobs = new Set([...hiddenJobs, ...shown.filter((job) => terminal.has(job.phase)).map((job) => job.id)]);
    render(latest);
    void window.api.publications.clear();
  });
  cancelAllBtn.addEventListener('click', async () => {
    if (cancellingAll) return;
    const confirmed = await confirmDialog({
      title: '¿Cancelar toda la cola?',
      message: 'Se detendrán las conversiones, subidas y descargas activas, y se cancelarán todos los trabajos pendientes.',
      confirmLabel: 'Cancelar todo',
      danger: true
    });
    if (!confirmed) return;
    cancellingAll = true;
    render(latest);
    try {
      await Promise.all([
        cancelAllPublications(),
        window.api.convert.cancelAll(),
        downloads.some((job) => !terminal.has(downloadPhases[job.phase]))
          ? window.api.freeframe.downloadCancelAll()
          : Promise.resolve()
      ]);
    } finally {
      cancellingAll = false;
      render(latest);
    }
  });
  resumeAllBtn.addEventListener('click', async () => {
    if (resumingAll || cancellingAll) return;
    resumingAll = true;
    followOnNextRender = true;
    render(latest);
    try {
      await resumeAllPublications();
    } finally {
      resumingAll = false;
      render(latest);
    }
  });
  onPublicationQueue(render);
  const updateConversions = (jobs: ConversionJobSnapshot[]): void => {
    activeConversions = jobs;
    render(latest);
  };
  window.api.convert.onJobs(updateConversions);
  void window.api.convert.jobs().then(updateConversions);
  // Tercera fuente: las descargas. Al encolar una nueva, la cola se abre sola
  // para que el usuario no tenga que buscar dónde se ve el avance.
  const updateDownload = (jobs: DownloadSnapshot[]): void => {
    const known = new Set(downloads.map((job) => job.id));
    const added = jobs.filter((job) => !known.has(job.id));
    downloads = jobs;
    if (added.length) {
      for (const job of added) hiddenJobs.delete(`${DOWNLOAD_PREFIX}${job.id}`);
      expanded = true;
      followOnNextRender = true;
    }
    render(latest);
  };
  window.api.freeframe.onDownloadChanged(updateDownload);
  void window.api.freeframe.downloadState().then((response) => {
    if (response.ok) updateDownload(response.data ?? []);
  });
}
