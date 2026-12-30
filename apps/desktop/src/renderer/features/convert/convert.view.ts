'use strict';

import { byId, el, clear, emptyState } from '../../core/dom.js';
import { formatSize, formatEta } from '../../core/format.js';
import { record } from '../../core/activity-log.js';
import type {
  ConversionBatchEvent,
  ConversionProbe,
  ConversionProgress,
  ConversionResourceProfile,
  ConversionWaiting,
  ConvertSuccess
} from '../../../shared/contracts/index.js';
import { preflightFiles, preflightMessage } from '../../core/file-preflight.js';
import { confirmDialog } from '../../core/prompt-dialog.js';
import { icon } from '../../core/icons.js';

/**
 * Vista Convertir: seleccion de archivos, cola secuencial y progreso.
 * Misma logica que antes de las pestañas; lo unico nuevo es que avisa
 * a la Biblioteca cuando termina una conversion.
 */

const fileBtn = byId<HTMLButtonElement>('file-btn');
const addMoreContainer = byId('add-more-container');
const addMoreBtn = byId<HTMLButtonElement>('add-more-btn');
const clearListBtn = byId<HTMLButtonElement>('clear-list-btn');
const fileListContainer = byId('file-list-container');
const convertBtn = byId<HTMLButtonElement>('convert-btn');
const globalStatusContainer = byId('global-status-container');
const globalStatusText = byId('global-status-text');
const globalProgressFill = byId<HTMLElement>('global-progress-fill');
const profileSelect = byId<HTMLSelectElement>('conversion-profile');
const PROFILE_KEY = 'conversion.resourceProfile';
byId<HTMLElement>('convert-file-icon').replaceChildren(icon('folder'));

type QueueStatus = 'pending' | 'converting' | 'done' | 'error' | 'cancelled';
interface QueueFile { path: string; name: string; status: QueueStatus; percent: number | null; etaSec: number | null }
interface RowNodes {
  status: HTMLElement; cancelBtn: HTMLButtonElement; bar: HTMLElement; fill: HTMLElement; detail: HTMLElement;
}

const STATUS_TEXT: Record<QueueStatus, string> = {
  pending: '⏳ Pendiente',
  converting: '🔄 Convirtiendo',
  done: '✅ Listo',
  error: '❌ Error',
  cancelled: '⊘ Cancelado'
};

/** @type {{path,name,status,percent,etaSec}[]} */
let selectedFiles: QueueFile[] = [];
let isConverting = false;
let isCancellingAll = false;

/** Se notifica al terminar cada conversion para refrescar la Biblioteca. */
let onConversionDone: () => void = () => {};

/**
 * Referencias a los nodos de cada fila, indexadas por ruta.
 * Durante la conversion llegan varios eventos de progreso por segundo:
 * rearmar la lista entera en cada uno provocaria parpadeo y trabajo inutil,
 * por eso se actualizan los nodos puntuales.
 */
const rowNodes = new Map<string, RowNodes>();

function findFile(filePath: string): QueueFile | undefined {
  return selectedFiles.find((f) => f.path === filePath);
}

// --- Render ---

function renderFileList(): void {
  clear(fileListContainer);
  rowNodes.clear();

  if (selectedFiles.length === 0) {
    fileListContainer.appendChild(emptyState('Ningún archivo seleccionado'));
    fileListContainer.appendChild(addMoreContainer);
    updateActionState();
    fileBtn.hidden = false;
    addMoreContainer.hidden = true;
    return;
  }

  fileBtn.hidden = true;
  addMoreContainer.hidden = false;
  updateActionState();

  for (const fileObj of selectedFiles) {
    fileListContainer.appendChild(buildRow(fileObj));
  }
  fileListContainer.appendChild(addMoreContainer);
}

function hasPendingFiles(): boolean {
  return selectedFiles.some((file) => file.status === 'pending');
}

function updateActionState(): void {
  addMoreBtn.disabled = isConverting;
  clearListBtn.disabled = isConverting;
  convertBtn.disabled = isConverting ? isCancellingAll : !hasPendingFiles();
}

function buildRow(fileObj: QueueFile): HTMLElement {
  const item = el('div', 'file-item');
  const head = el('div', 'file-item-head');

  const name = el('span', 'file-name', fileObj.name);
  name.title = fileObj.path;

  const right = el('div', 'file-item-actions');
  const status = el('span', `file-status status-${fileObj.status}`, STATUS_TEXT[fileObj.status]);

  // La X solo existe mientras ese archivo se convierte.
  const cancelBtn = el('button', 'cancel-btn', '✕');
  cancelBtn.title = 'Cancelar este archivo';
  cancelBtn.hidden = fileObj.status !== 'converting';
  cancelBtn.addEventListener('click', () => cancelFile(fileObj.path));

  right.append(status, cancelBtn);
  head.append(name, right);

  // Barra propia de la fila, oculta salvo mientras convierte.
  const bar = el('div', 'file-progress');
  bar.hidden = fileObj.status !== 'converting';

  const fill = el('div', 'file-progress-fill');
  bar.appendChild(fill);

  // Detalle de calidades: se completa al terminar el analisis del video.
  const detail = el('div', 'file-detail');
  detail.hidden = true;

  item.append(head, bar, detail);

  rowNodes.set(fileObj.path, { status, cancelBtn, bar, fill, detail });
  return item;
}

/** Muestra que calidades se van a generar, apenas se analiza el video. */
function applyProbe({ file, info, ladder, backend }: ConversionProbe): void {
  const nodes = rowNodes.get(file);
  if (!nodes || !Array.isArray(ladder) || ladder.length === 0) return;

  const quality = ladder.map((r) => r.name).join(' · ');
  const source = info && info.width ? `${info.width}×${info.height}` : '';
  // El motor en pantalla: si los drivers fallan y cae a CPU, se ve acá en vez
  // de quedar sepultado en el registro de actividad.
  const engine = backend
    ? ` · ${backend.accelerated ? `tarjeta de video (${backend.label})` : 'procesador'}`
    : '';

  nodes.detail.textContent = (source ? `${source} → ${quality}` : quality) + engine;
  nodes.detail.hidden = false;
}

/** Al terminar, reemplaza el detalle por el resultado real. */
function applyResult(filePath: string, result: ConvertSuccess): void {
  const nodes = rowNodes.get(filePath);
  if (!nodes || !result || !Array.isArray(result.renditions)) return;

  const quality = result.renditions.map((r) => r.name).join(' · ');
  const size = formatSize(result.sizeBytes);

  nodes.detail.textContent = size ? `${quality} · ${size}` : quality;
  nodes.detail.hidden = false;
}

function setStatus(filePath: string, status: QueueStatus): void {
  const fileObj = findFile(filePath);
  if (!fileObj) return;

  fileObj.status = status;
  if (status !== 'converting') {
    fileObj.percent = null;
    fileObj.etaSec = null;
  }

  const nodes = rowNodes.get(filePath);
  if (!nodes) return;

  nodes.status.className = `file-status status-${status}`;
  nodes.status.textContent = STATUS_TEXT[status];
  nodes.cancelBtn.hidden = status !== 'converting';
  nodes.cancelBtn.disabled = false;
  nodes.bar.hidden = status !== 'converting';

  if (status === 'converting') {
    nodes.fill.style.width = '0%';
    nodes.fill.classList.add('indeterminate');
  }
}

/**
 * La conversión existe pero todavía no arrancó FFmpeg: espera turno o memoria.
 * Se avisa en la fila para que la pausa no parezca un cuelgue.
 */
function applyWaiting({ file, reason }: ConversionWaiting): void {
  const fileObj = findFile(file);
  if (!fileObj || fileObj.status !== 'converting') return;

  const nodes = rowNodes.get(file);
  if (!nodes) return;

  nodes.fill.classList.add('indeterminate');
  nodes.status.textContent = reason === 'memory'
    ? '⏸ Esperando memoria libre'
    : '⏸ Esperando turno';
}

function applyProgress({ file, percent, etaSec }: ConversionProgress): void {
  const fileObj = findFile(file);
  if (!fileObj || fileObj.status !== 'converting') return;

  fileObj.percent = percent;
  fileObj.etaSec = etaSec;

  const nodes = rowNodes.get(file);
  if (!nodes) return;

  // Sin duracion conocida no hay porcentaje: se deja la barra animada.
  if (percent === null) {
    nodes.fill.classList.add('indeterminate');
    nodes.status.textContent = STATUS_TEXT.converting;
    return;
  }

  nodes.fill.classList.remove('indeterminate');
  nodes.fill.style.width = `${percent}%`;

  const eta = formatEta(etaSec);
  nodes.status.textContent = eta
    ? `${Math.round(percent)}% · ${eta}`
    : `${Math.round(percent)}%`;
}

// --- Acciones ---

async function cancelFile(filePath: string): Promise<void> {
  const nodes = rowNodes.get(filePath);
  if (nodes) nodes.cancelBtn.disabled = true;
  await window.api.convert.cancel(filePath);
}

async function handleFileSelection(): Promise<void> {
  const filePaths = await window.api.files.pick();
  if (!filePaths || filePaths.length === 0) return;
  fileBtn.setAttribute('aria-busy', 'true');
  const checked = await preflightFiles(filePaths).finally(() => fileBtn.removeAttribute('aria-busy'));

  for (const p of checked.accepted) {
    if (findFile(p)) continue; // ya estaba en la lista
    const fileName = p.split(/[/\\]/).pop() || p;
    selectedFiles.push({ path: p, name: fileName, status: 'pending', percent: null, etaSec: null });
  }

  globalStatusContainer.classList.remove('visible');
  const warning = preflightMessage(checked);
  if (warning) {
    globalStatusContainer.classList.add('visible');
    globalStatusText.className = 'warning';
    globalStatusText.textContent = warning;
  }
  renderFileList();
}

function clearFileList(): void {
  if (isConverting) return;

  selectedFiles = [];
  globalStatusContainer.classList.remove('visible');
  globalStatusText.className = '';
  globalStatusText.textContent = '';
  globalProgressFill.style.background = '';
  globalProgressFill.style.width = '0%';
  renderFileList();
}

/**
 * Mientras hay una conversion en curso el boton principal pasa a
 * cancelar toda la cola: estaria deshabilitado igual, y asi el usuario
 * tiene una salida clara sin agregar controles nuevos.
 */
function setConvertingUI(active: boolean): void {
  isConverting = active;
  if (!active) isCancellingAll = false;
  convertBtn.replaceChildren();
  if (active && isCancellingAll) convertBtn.append(el('span', 'button-spinner'), document.createTextNode('Cancelando...'));
  else convertBtn.textContent = active ? 'Cancelar todo' : 'Iniciar Conversión';
  convertBtn.classList.toggle('btn-danger', active);
  convertBtn.classList.toggle('btn-primary', !active);
  updateActionState();
}

/**
 * El lote corre en el proceso principal; aca solo se pinta lo que informa.
 *
 * El bucle vivia en esta ventana y encadenaba un `convert.run` tras otro. Al
 * minimizar, Chromium estrangula este codigo: el archivo en curso terminaba,
 * pero el salto al siguiente podia esperar a que alguien restaurara la
 * ventana. Ahora solo se pide arrancar y se escucha.
 */
function applyBatch(event: ConversionBatchEvent): void {
  const { state, phase, file, result } = event;

  // El estado llega completo en cada aviso, asi que repintar desde el es
  // suficiente incluso si la ventana se recargo a mitad del lote.
  for (const item of state.files) {
    const fileObj = findFile(item.file);
    if (!fileObj) continue;
    const status: QueueStatus = item.status === 'converting' ? 'converting' : item.status;
    if (fileObj.status !== status) setStatus(item.file, status);
  }

  if (state.running) {
    setConvertingUI(true);
    globalStatusContainer.classList.add('visible');
    if (state.total > 0) {
      globalProgressFill.style.width = `${(state.completed / state.total) * 100}%`;
    }
    const busy = state.files.filter((item) => item.status === 'converting');
    const current = state.current ? findFile(state.current) : null;
    if (busy.length > 1) {
      globalStatusText.textContent =
        `Procesando ${busy.length} a la vez (${state.completed}/${state.total} listos)`;
    } else if (current) {
      globalStatusText.textContent =
        `Procesando (${Math.min(state.completed + 1, state.total)}/${state.total}): ${current.name}`;
    }
  }

  if (phase === 'file-done' && file && result) {
    const fileObj = findFile(file);
    if (result.success) {
      applyResult(file, result);
      if (fileObj) {
        const engine = result.usedCopy ? 'copia directa' : (result.backendLabel || 'CPU');
        record('success', 'Conversión', `${fileObj.name} convertido correctamente.`,
          `${engine} · ${result.renditions.length} calidades · ${formatSize(result.sizeBytes)}`);
      }
    } else if (!result.cancelled) {
      console.error('Error en', fileObj?.name || file, result.error);
    }
  }

  if (phase === 'done') {
    let successCount = 0;
    let errorCount = 0;
    let cancelledCount = 0;
    for (const item of state.files) {
      if (item.status === 'done') successCount++;
      else if (item.status === 'error') errorCount++;
      else if (item.status === 'cancelled') cancelledCount++;
    }
    finishConversion({ successCount, errorCount, cancelledCount });
  }
}

async function startConversion(): Promise<void> {
  const queue = selectedFiles.filter((file) => file.status === 'pending');
  if (queue.length === 0) return;

  setConvertingUI(true);
  globalStatusContainer.classList.add('visible');
  globalStatusText.className = '';
  globalStatusText.textContent = `Procesando (1/${queue.length}): ${queue[0]!.name}`;
  globalProgressFill.style.background = '';
  globalProgressFill.style.width = '0%';

  // Secuencial en el proceso principal: convertir en paralelo saturaria CPU y disco.
  const state = await window.api.convert.runBatch(queue.map((file) => file.path));
  // Si el lote no arranco (por ejemplo ya habia uno vivo) no hay eventos que
  // esperar y la interfaz se quedaria colgada en "Cancelar todo".
  if (!state.running) setConvertingUI(false);
}

function finishConversion({ successCount, errorCount, cancelledCount }: {
  successCount: number; errorCount: number; cancelledCount: number;
}): void {
  globalProgressFill.style.width = '100%';

  const parts = [];
  if (successCount) parts.push(`${successCount} convertidos`);
  if (errorCount) parts.push(`${errorCount} fallidos`);
  if (cancelledCount) parts.push(`${cancelledCount} cancelados`);

  if (errorCount === 0 && cancelledCount === 0) {
    globalStatusText.textContent = `¡Todo completado! (${successCount} videos convertidos)`;
    globalStatusText.classList.add('success');
  } else {
    globalStatusText.textContent = `Finalizado: ${parts.join(', ')}.`;
    globalStatusText.classList.add('warning');
    globalProgressFill.style.background = 'var(--warning)';
  }

  setConvertingUI(false);

  // La Biblioteca quedo desactualizada: se avisa una sola vez, al final.
  if (successCount > 0 || errorCount > 0 || cancelledCount > 0) onConversionDone();
}

// --- Inicializacion ---

function normalizeProfile(value: unknown): ConversionResourceProfile {
  return value === 'balanced' || value === 'turbo' ? value : 'turbo3';
}

export function init({ onConverted }: { onConverted?: () => void } = {}): void {
  if (typeof onConverted === 'function') onConversionDone = onConverted;

  // "Turbo (3 a la vez)" es el valor por defecto. Los otros perfiles solo se
  // muestran si el usuario los eligió, para no revertir su decisión.
  void window.api.preferences.get<ConversionResourceProfile>(PROFILE_KEY, 'turbo3').then((response) => {
    profileSelect.value = normalizeProfile(response.ok ? response.data : null);
  });
  profileSelect.addEventListener('change', () => {
    const profile = normalizeProfile(profileSelect.value);
    profileSelect.value = profile;
    void window.api.preferences.set(PROFILE_KEY, profile);
  });

  fileBtn.addEventListener('click', handleFileSelection);
  addMoreBtn.addEventListener('click', handleFileSelection);
  clearListBtn.addEventListener('click', clearFileList);

  convertBtn.addEventListener('click', async () => {
    if (isConverting) {
      if (isCancellingAll) return;
      const confirmed = await confirmDialog({
        title: '¿Cancelar todas las conversiones?',
        message: 'Se detendrá el video activo y se cancelarán los videos pendientes.',
        confirmLabel: 'Cancelar todo',
        danger: true
      });
      if (!confirmed) return;
      isCancellingAll = true;
      setConvertingUI(true);
      globalStatusText.textContent = 'Cancelando toda la cola...';
      // Marca los pendientes para que el bucle no los procese.
      for (const f of selectedFiles) {
        if (f.status === 'pending') setStatus(f.path, 'cancelled');
      }
      await window.api.convert.cancelAll();
      return;
    }
    await startConversion();
  });

  window.api.convert.onProgress(applyProgress);
  window.api.convert.onProbe(applyProbe);
  window.api.convert.onWaiting(applyWaiting);
  window.api.convert.onBatch(applyBatch);

  // Si la ventana se recargo con un lote vivo, se recuperan las filas y el
  // estado del boton en vez de mostrar una lista vacia con todo en marcha.
  void window.api.convert.batchState().then((state) => {
    if (!state.running && !state.total) return;
    for (const item of state.files) {
      if (findFile(item.file)) continue;
      const fileName = item.file.split(/[/\\]/).pop() || item.file;
      selectedFiles.push({ path: item.file, name: fileName, status: 'pending', percent: null, etaSec: null });
    }
    renderFileList();
    applyBatch({ phase: state.running ? 'start' : 'done', state, file: null, result: null });
  });

  // Estado inicial de la lista (sin esto el contenedor queda vacio al arrancar).
  renderFileList();
}

/** True si hay una conversion en curso (lo consulta el aviso de cierre). */
export function isBusy(): boolean {
  return isConverting;
}
