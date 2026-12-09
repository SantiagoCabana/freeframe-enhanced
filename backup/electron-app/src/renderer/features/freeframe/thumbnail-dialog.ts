'use strict';

import { el } from '../../core/dom.js';
import { attachVideoPlayer } from '../../core/video-player.js';

export type ThumbnailSelection = { filePath: string } | { streamUrl: string; timeSeconds: number };

function timeLabel(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export function openThumbnailDialog(assetName: string, streamUrl: string): Promise<ThumbnailSelection | null> {
  return new Promise((resolve) => {
    const backdrop = el('div', 'modal-backdrop');
    const dialog = el('section', 'thumbnail-dialog');
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-labelledby', 'thumbnail-dialog-title');

    const header = el('header', 'thumbnail-dialog-header');
    const title = el('h2', null, 'Agregar miniatura');
    title.id = 'thumbnail-dialog-title';
    const close = el('button', 'icon-btn', '✕');
    close.type = 'button';
    close.setAttribute('aria-label', 'Cerrar');
    header.append(title, close);

    const tabs = el('div', 'thumbnail-tabs');
    tabs.setAttribute('role', 'tablist');
    const frameTab = el('button', 'thumbnail-tab is-active', 'Seleccionar del video');
    const uploadTab = el('button', 'thumbnail-tab', 'Subir imagen');
    frameTab.type = uploadTab.type = 'button';
    frameTab.id = 'thumbnail-frame-tab';
    uploadTab.id = 'thumbnail-upload-tab';
    frameTab.setAttribute('role', 'tab');
    uploadTab.setAttribute('role', 'tab');
    frameTab.setAttribute('aria-selected', 'true');
    uploadTab.setAttribute('aria-selected', 'false');
    frameTab.setAttribute('aria-controls', 'thumbnail-frame-panel');
    uploadTab.setAttribute('aria-controls', 'thumbnail-upload-panel');
    frameTab.tabIndex = 0;
    uploadTab.tabIndex = -1;
    tabs.append(frameTab, uploadTab);

    const framePanel = el('div', 'thumbnail-panel');
    framePanel.id = 'thumbnail-frame-panel';
    framePanel.setAttribute('role', 'tabpanel');
    framePanel.setAttribute('aria-labelledby', frameTab.id);
    const video = document.createElement('video');
    video.className = 'thumbnail-video';
    video.crossOrigin = 'anonymous';
    video.preload = 'auto';
    video.playsInline = true;
    video.setAttribute('aria-label', `Elegir fotograma de ${assetName}`);
    const slider = document.createElement('input');
    slider.type = 'range'; slider.min = '0'; slider.max = '0'; slider.step = '0.04'; slider.value = '0';
    slider.className = 'thumbnail-timeline';
    slider.setAttribute('aria-label', 'Fotograma de la miniatura');
    const timing = el('div', 'thumbnail-timing');
    const current = el('span', null, '0:00');
    const total = el('span', null, '0:00');
    timing.append(current, el('span', null, 'Arrastra para elegir un fotograma'), total);
    const keyHint = el('p', 'thumbnail-key-hint', 'Usa ← y → para avanzar por fotogramas. Mantén Shift para saltar 1 segundo.');
    framePanel.append(video, slider, timing, keyHint);

    const uploadPanel = el('div', 'thumbnail-panel thumbnail-upload-panel');
    uploadPanel.id = 'thumbnail-upload-panel';
    uploadPanel.setAttribute('role', 'tabpanel');
    uploadPanel.setAttribute('aria-labelledby', uploadTab.id);
    uploadPanel.hidden = true;
    uploadPanel.append(
      el('strong', null, 'Seleccione un archivo para subir'),
      el('p', null, 'Elige o arrastra aquí una imagen JPG, PNG o WEBP. Máx. 10MB.')
    );
    const choose = el('button', 'mini-btn settings-save', 'Elegir imagen del equipo');
    choose.type = 'button';
    const chosen = el('span', 'thumbnail-chosen', 'Ningún archivo seleccionado');
    uploadPanel.append(choose, chosen);

    const error = el('p', 'form-error'); error.hidden = true;
    const footer = el('footer', 'thumbnail-dialog-footer');
    const cancel = el('button', 'mini-btn', 'Cancelar'); cancel.type = 'button';
    const save = el('button', 'mini-btn settings-save', 'Usar miniatura'); save.type = 'button';
    footer.append(cancel, save);
    dialog.append(header, tabs, framePanel, uploadPanel, error, footer);
    backdrop.appendChild(dialog);

    let mode: 'frame' | 'upload' = 'frame';
    let filePath: string | null = null;
    let cleanup: (() => void) | null = null;
    let finished = false;

    const finish = (selection: ThumbnailSelection | null): void => {
      if (finished) return;
      finished = true;
      cleanup?.();
      document.removeEventListener('keydown', onKeydown, true);
      backdrop.remove();
      resolve(selection);
    };
    const switchMode = (next: 'frame' | 'upload'): void => {
      mode = next;
      framePanel.hidden = next !== 'frame'; uploadPanel.hidden = next !== 'upload';
      frameTab.classList.toggle('is-active', next === 'frame'); uploadTab.classList.toggle('is-active', next === 'upload');
      frameTab.setAttribute('aria-selected', String(next === 'frame'));
      uploadTab.setAttribute('aria-selected', String(next === 'upload'));
      frameTab.tabIndex = next === 'frame' ? 0 : -1;
      uploadTab.tabIndex = next === 'upload' ? 0 : -1;
    };
    const selectFile = (selected: string): void => {
      if (!/\.(?:jpe?g|png|webp)$/i.test(selected)) {
        throw new Error('Selecciona una imagen JPG, PNG o WEBP.');
      }
      filePath = selected;
      chosen.textContent = filePath.split(/[\\/]/).pop() || filePath;
    };
    if (!streamUrl) {
      frameTab.disabled = true;
      frameTab.title = 'El video no está disponible para seleccionar un fotograma.';
      switchMode('upload');
    }
    const seek = (value: number): void => {
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      video.currentTime = Math.max(0, Math.min(duration, value));
      slider.value = String(video.currentTime);
      current.textContent = timeLabel(video.currentTime);
    };
    const onKeydown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') { finish(null); return; }
      if (mode === 'frame' && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault();
        const amount = event.shiftKey ? 1 : 1 / 25;
        seek(video.currentTime + (event.key === 'ArrowRight' ? amount : -amount));
      }
    };

    frameTab.addEventListener('click', () => switchMode('frame'));
    uploadTab.addEventListener('click', () => switchMode('upload'));
    tabs.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const next = mode === 'frame' ? 'upload' : 'frame';
      if (next === 'frame' && frameTab.disabled) return;
      switchMode(next);
      (next === 'frame' ? frameTab : uploadTab).focus();
    });
    close.addEventListener('click', () => finish(null)); cancel.addEventListener('click', () => finish(null));
    backdrop.addEventListener('click', (event) => { if (event.target === backdrop) finish(null); });
    video.addEventListener('loadedmetadata', () => {
      slider.max = String(video.duration || 0); total.textContent = timeLabel(video.duration); seek(0);
    });
    video.addEventListener('timeupdate', () => { slider.value = String(video.currentTime); current.textContent = timeLabel(video.currentTime); });
    slider.addEventListener('input', () => seek(Number(slider.value)));
    choose.addEventListener('click', async () => {
      error.hidden = true;
      try {
        const selected = await window.api.files.pickImage();
        if (!selected) return;
        selectFile(selected);
      } catch (cause) {
        error.textContent = cause instanceof Error ? cause.message : 'No se pudo abrir el selector de imágenes.';
        error.hidden = false;
      }
    });
    for (const eventName of ['dragenter', 'dragover']) {
      uploadPanel.addEventListener(eventName, (event) => {
        event.preventDefault();
        event.stopPropagation();
        uploadPanel.classList.add('is-drag-over');
      });
    }
    uploadPanel.addEventListener('dragleave', (event) => {
      event.preventDefault();
      event.stopPropagation();
      uploadPanel.classList.remove('is-drag-over');
    });
    uploadPanel.addEventListener('drop', (event) => {
      event.preventDefault();
      event.stopPropagation();
      uploadPanel.classList.remove('is-drag-over');
      error.hidden = true;
      try {
        const [selected] = event.dataTransfer
          ? window.api.files.pathsFromDrop(event.dataTransfer.files)
          : [];
        if (!selected) throw new Error('No se pudo leer la imagen seleccionada.');
        selectFile(selected);
      } catch (cause) {
        error.textContent = cause instanceof Error ? cause.message : 'No se pudo leer la imagen seleccionada.';
        error.hidden = false;
      }
    });
    save.addEventListener('click', async () => {
      error.hidden = true;
      try {
        if (mode === 'upload') {
          if (!filePath) throw new Error('Selecciona una imagen.');
          finish({ filePath });
        } else finish({ streamUrl, timeSeconds: video.currentTime });
      } catch (cause) {
        error.textContent = cause instanceof Error ? cause.message : 'No se pudo preparar la miniatura.';
        error.hidden = false;
      }
    });

    document.addEventListener('keydown', onKeydown, true);
    document.body.appendChild(backdrop);
    if (streamUrl) {
      attachVideoPlayer(video, streamUrl, undefined, {
        onError: (failure) => {
          if (finished) return;
          error.textContent = failure.message;
          error.hidden = false;
        }
      }).then((dispose) => {
        if (finished) dispose();
        else cleanup = dispose;
      }).catch((cause: unknown) => {
        if (finished) return;
        error.textContent = cause instanceof Error ? cause.message : 'No se pudo cargar el video.';
        error.hidden = false;
      });
    }
  });
}
