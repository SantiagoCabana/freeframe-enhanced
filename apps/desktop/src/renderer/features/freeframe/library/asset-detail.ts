/**
 * Detalle de un video.
 */

import type { AssetSummary, AssetVersionSummary, ThumbnailHistoryItem } from '../../../../shared/contracts/index.js';
import { clear, el, emptyState } from '../../../core/dom.js';
import { attachFloatingMenu, type FloatingMenuEntry } from '../../../core/floating-menu.js';
import { formatDate, formatSize } from '../../../core/format.js';
import { icon } from '../../../core/icons.js';
import { attachVideoPlayer } from '../../../core/video-player.js';
import { openThumbnailDialog } from '../thumbnail-dialog.js';
import { assetActions, newVersion, report } from './actions.js';
import { cachedRead, viewCache } from './cache.js';
import { forgetCovers, stableCover } from './covers.js';
import { barNode, detailNode, gridNode, refreshBtn } from './dom-refs.js';
import { load } from './lifecycle.js';
import { saveNavigation, scheduleNavigationSave } from './navigation-store.js';
import { confirmDialog } from '../../../core/prompt-dialog.js';
import { buildShareSection } from './share-section.js';
import { currentAsset, disposePlayer, loadGeneration, menuSeq, pendingScrollTop, projectId, setCurrentAsset, setDisposePlayer, setMenuSeq, setPendingScrollTop, setView, trail, view } from './state.js';
import { errorMessage } from './types.js';
import { assetWebUrl } from './urls.js';
import { fallbackToGrid } from './views.js';

/**
 * Campo de descripcion editable en el sitio.
 *
 * Se guarda despues de una pausa y tambien al salir del campo. Si el usuario
 * sigue escribiendo mientras hay una solicitud en curso, se programa otra
 * escritura al terminar para no perder el ultimo cambio.
 */
export type EditableAssetField = 'name' | 'description';

/**
 * Version que se previsualiza en esta ventana, por video. Es una eleccion
 * local: nunca cambia lo que reproduce el enlace compartido. Solo la opcion
 * "Publicar vN" del menu de versiones lo hace.
 */
const previewedVersions = new Map<string, string>();

function isReadyVersion(version: AssetVersionSummary): boolean {
  return version.processing_status === 'ready';
}

function defaultVersion(versions: AssetVersionSummary[]): AssetVersionSummary | null {
  return versions.find((version) => version.is_published && isReadyVersion(version))
    || versions.find(isReadyVersion)
    || null;
}

function previewedVersion(assetId: string, versions: AssetVersionSummary[]): AssetVersionSummary | null {
  const chosen = previewedVersions.get(assetId);
  const match = chosen ? versions.find((version) => version.id === chosen && isReadyVersion(version)) : null;
  if (!match) previewedVersions.delete(assetId);
  return match || defaultVersion(versions);
}

function versionLabel(version: AssetVersionSummary): string {
  return `Versión ${version.version_number}`;
}

function versionTag(version: AssetVersionSummary): string {
  return `v${version.version_number}`;
}

function versionState(version: AssetVersionSummary): string {
  if (version.processing_status === 'failed') return 'con error';
  if (!isReadyVersion(version)) return 'procesando';
  return formatDate(version.ready_at || version.created_at);
}

async function publishVersion(asset: AssetSummary, version: AssetVersionSummary,
  keepScroll: () => void): Promise<void> {
  const versionId = version.id;
  if (!versionId) return;
  const confirmed = await confirmDialog({
    title: `¿Publicar la ${versionLabel(version).toLowerCase()}?`,
    message: 'Quienes abran el enlace de este video verán esta versión. La dirección y los ajustes del enlace no cambian.',
    confirmLabel: `Publicar ${versionTag(version)}`
  });
  if (!confirmed) return;
  try {
    const response = await window.api.freeframe.publishVersion(asset.id, versionId);
    if (!response.ok) { report(response.error || 'No se pudo publicar la versión.'); return; }
    report(`${versionLabel(version)} publicada.`);
    viewCache.delete(`asset:${asset.id}`);
    keepScroll();
    await load({ force: true });
  } catch (cause) {
    report(errorMessage(cause, 'No se pudo publicar la versión.'));
  }
}

/**
 * Selector de versiones compacto, al estilo de Vimeo: un "v3 ▾" junto a
 * Actualizar. Elegir una version solo cambia lo que se ve en esta ventana;
 * publicar es una opcion aparte al final del menu, con su confirmacion.
 * Con una sola version no hay nada que elegir: se muestra "v1" sin menu.
 */
function buildVersionMenu(asset: AssetSummary, versions: AssetVersionSummary[],
  selected: AssetVersionSummary | null, keepScroll: () => void): HTMLButtonElement | null {
  const listed = versions.filter((version) => version.id);
  const shown = selected || listed[0] || null;
  if (!shown) return null;

  const button = el('button', 'mini-btn toolbar-version-btn');
  button.id = 'remote-version-menu';
  button.type = 'button';
  button.appendChild(el('span', 'toolbar-version-label', versionTag(shown)));

  if (listed.length < 2) {
    button.disabled = true;
    button.classList.add('is-single');
    button.title = shown.is_published ? 'Única versión, publicada' : 'Única versión';
    button.setAttribute('aria-label', `${versionLabel(shown)}, única versión`);
    return button;
  }

  button.appendChild(icon('chevron-down', 'toolbar-version-chevron'));
  button.title = 'Cambiar de versión';
  button.setAttribute('aria-label', `${versionLabel(shown)}. Cambiar de versión`);
  attachFloatingMenu(button, () => {
    const entries: FloatingMenuEntry[] = listed.map((version) => {
      // `listed` ya descarta las versiones sin id.
      const versionId = String(version.id);
      const isShown = version.id === shown.id;
      return {
        label: versionTag(version),
        meta: versionState(version),
        checked: isShown,
        disabled: !isReadyVersion(version),
        dotLabel: version.is_published ? 'Publicada' : undefined,
        run: () => {
          if (isShown || !isReadyVersion(version)) return;
          previewedVersions.set(asset.id, versionId);
          keepScroll();
          void load();
        }
      };
    });
    if (!shown.is_published && isReadyVersion(shown)) {
      entries.push({ separator: true }, {
        label: `Publicar ${versionTag(shown)}`,
        icon: 'upload',
        run: () => publishVersion(asset, shown, keepScroll)
      });
    }
    return entries;
  }, `versions-${asset.id}`);
  return button;
}

function updateAssetLocally(asset: AssetSummary, field: EditableAssetField, value: string): void {
  if (field === 'name') {
    asset.name = value;
    if (currentAsset?.id === asset.id) currentAsset.name = value;
    const assetTrail = trail.find((step) => step.type === 'asset' && step.id === asset.id);
    if (assetTrail) assetTrail.name = value;
  } else {
    asset.description = value || null;
    if (currentAsset?.id === asset.id) currentAsset.description = value || null;
  }

  const cached = viewCache.get(`asset:${asset.id}`);
  if (cached && !Array.isArray(cached) && 'asset' in cached) {
    if (field === 'name') cached.asset.name = value;
    else cached.asset.description = value || null;
  }

  if (field === 'name') {
    for (const cachedValue of viewCache.values()) {
      if (Array.isArray(cachedValue) || !('assets' in cachedValue)) continue;
      const listed = cachedValue.assets.find((item) => item.id === asset.id);
      if (listed) listed.name = value;
    }
  }
}

function buildEditableAssetField(
  asset: AssetSummary,
  field: EditableAssetField,
  options: { label: string; maxLength: number; placeholder: string; multiline?: boolean }
): HTMLElement {
  const wrap = el('div', 'detail-edit-field');
  const heading = el('div', 'detail-edit-heading');
  heading.appendChild(el('h3', 'detail-section-title', options.label));
  wrap.appendChild(heading);

  const content = el('div', 'detail-edit-content');
  const counter = el('span', 'detail-character-count');

  const input = options.multiline ? document.createElement('textarea') : document.createElement('input');
  input.className = options.multiline ? 'detail-edit-input detail-description-input' : 'detail-edit-input detail-title-input';
  input.maxLength = options.maxLength;
  input.placeholder = options.placeholder;
  input.value = field === 'name' ? asset.name : asset.description || '';
  input.setAttribute('aria-label', `${options.label} de ${asset.name}`);
  content.appendChild(input);

  const foot = el('div', 'detail-edit-foot');
  const state = el('span', 'detail-save-state', '');
  foot.append(counter, state);
  content.appendChild(foot);
  wrap.appendChild(content);

  let lastSaved = input.value;
  let saving = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending = false;

  const updateCounter = (): void => {
    counter.textContent = `${input.value.length}/${options.maxLength}`;
  };

  const setState = (text: string, kind = ''): void => {
    state.textContent = text;
    state.className = kind ? `detail-save-state ${kind}` : 'detail-save-state';
  };

  const save = async (): Promise<void> => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (saving) {
      pending = true;
      return;
    }
    const value = input.value.trim();
    if (value === lastSaved.trim()) return;
    if (field === 'name' && !value) {
      setState('El título no puede quedar vacío.', 'is-error');
      return;
    }
    saving = true;
    pending = false;
    setState('Guardando…');
    try {
      const changes = field === 'name' ? { name: value } : { description: value || null };
      const response = await window.api.freeframe.updateAsset(asset.id, changes);
      if (!response || !response.ok) {
        setState((response && response.error) || 'No se pudo guardar.', 'is-error');
        return;
      }
      lastSaved = value;
      updateAssetLocally(asset, field, value);
      setState('Guardado', 'is-saved');
    } catch (cause) {
      setState(errorMessage(cause, 'No se pudo guardar.'), 'is-error');
    } finally {
      saving = false;
      if (pending) {
        pending = false;
        timer = setTimeout(save, 0);
      }
    }
  };

  input.addEventListener('input', () => {
    updateCounter();
    if (timer) clearTimeout(timer);
    if (input.value.trim() !== lastSaved.trim()) {
      setState('Guardado automático pendiente…');
      if (saving) pending = true;
      else timer = setTimeout(save, 800);
    } else setState('');
  });
  input.addEventListener('blur', () => {
    if (timer) clearTimeout(timer);
    save();
  });

  updateCounter();

  return wrap;
}

function buildVideoDetails(asset: AssetSummary, file: NonNullable<AssetVersionSummary['files']>[number], streamUrl: string,
  versions: AssetVersionSummary[], shown: AssetVersionSummary | null): HTMLElement {
  const block = el('section', 'video-details-block');
  block.appendChild(el('h2', 'video-details-heading', 'Detalles del video'));
  block.append(
    buildEditableAssetField(asset, 'name', {
      label: 'Título',
      maxLength: 128,
      placeholder: 'Título del video'
    }),
    buildEditableAssetField(asset, 'description', {
      label: 'Descripción',
      maxLength: 5000,
      placeholder: 'Describe de qué trata este video…',
      multiline: true
    })
  );

  const thumbnailRow = el('div', 'video-detail-row video-thumbnail-row');
  thumbnailRow.appendChild(el('h3', 'video-detail-label', 'Miniatura'));
  const thumbnailChoices = el('div', 'video-thumbnail-choices');
  const thumbnail = el('div', 'video-details-thumbnail');
  const thumbnailUrl = stableCover(asset.id, asset.thumbnail_url);
  if (thumbnailUrl) {
    const image = document.createElement('img');
    image.src = thumbnailUrl;
    image.alt = `Miniatura de ${asset.name}`;
    image.draggable = false;
    thumbnail.appendChild(image);
  } else thumbnail.appendChild(el('span', null, 'Sin miniatura'));

  const addThumbnail = el('button', 'video-add-thumbnail');
  addThumbnail.type = 'button';
  addThumbnail.setAttribute('aria-label', 'Agregar miniatura');
  addThumbnail.append(el('span', null, '+'), el('small', null, 'Agregar'));
  addThumbnail.addEventListener('click', async () => {
    const selection = await openThumbnailDialog(asset.name, streamUrl);
    if (!selection) return;
    addThumbnail.disabled = true;
    try {
      const response = await window.api.freeframe.uploadThumbnail(asset.id, selection);
      if (!response.ok) { report(response.error || 'No se pudo guardar la miniatura.'); return; }
      viewCache.delete(`asset:${asset.id}`);
      forgetCovers(asset.id);
      for (const cachedValue of viewCache.values()) {
        if (Array.isArray(cachedValue) || !('assets' in cachedValue)) continue;
        const listed = cachedValue.assets.find((item) => item.id === asset.id);
        if (listed) listed.thumbnail_url = null;
      }
      await load({ force: true });
    } catch (cause) {
      report(errorMessage(cause, 'No se pudo guardar la miniatura.'));
    } finally { addThumbnail.disabled = false; }
  });
  thumbnailChoices.append(addThumbnail, thumbnail);
  thumbnailRow.appendChild(thumbnailChoices);
  block.appendChild(thumbnailRow);

  window.api.freeframe.thumbnailHistory(asset.id).then((response) => {
    if (!thumbnailChoices.isConnected || !response.ok) return;
    const items = response.data || [];
    clear(thumbnailChoices);
    thumbnailChoices.appendChild(addThumbnail);
    const appendHistory = (item: ThumbnailHistoryItem): void => {
      const choice = el('button', item.isActive ? 'video-thumbnail-history is-active' : 'video-thumbnail-history');
      choice.type = 'button'; choice.title = item.isActive ? 'Miniatura actual' : 'Activar esta miniatura';
      const image = document.createElement('img'); image.src = item.url; image.alt = choice.title; image.draggable = false;
      choice.appendChild(image);
      if (item.isActive) choice.appendChild(el('span', 'video-thumbnail-active', 'Actual'));
      else choice.addEventListener('click', async () => {
        choice.disabled = true;
        const activated = await window.api.freeframe.activateThumbnail(asset.id, item.id);
        if (!activated.ok) { choice.disabled = false; report(activated.error); return; }
        viewCache.delete(`asset:${asset.id}`); forgetCovers(asset.id); await load({ force: true });
      });
      thumbnailChoices.appendChild(choice);
    };
    const active = items.find((item) => item.isActive);
    if (active) appendHistory(active);
    for (const item of items) if (!item.isActive) appendHistory(item);
    if (!items.length) thumbnailChoices.appendChild(thumbnail);
  });

  block.appendChild(el('h3', 'video-file-heading', 'Archivo'));
  const facts = el('dl', 'video-file-facts');
  const addFileFact = (label: string, value: string): void => {
    if (!value) return;
    const row = el('div', 'video-file-fact');
    row.append(el('dt', null, label), el('dd', null, value));
    facts.appendChild(row);
  };
  const mime = file.mime_type || '';
  const videoFormat = /mpegurl/i.test(mime)
    ? 'HLS'
    : mime.startsWith('video/')
      ? mime.slice('video/'.length).toUpperCase()
      : mime;
  addFileFact('Resolución', file.width && file.height ? `${file.width}×${file.height}` : '');
  addFileFact('Tamaño del archivo', formatSize(file.file_size_bytes));
  addFileFact('Formato de video', videoFormat);
  addFileFact('Proyección', 'Video estándar');
  addFileFact('FPS codificado', file.fps ? String(file.fps) : '');
  addFileFact('Archivo original', file.original_filename || '');
  addFileFact('Subido el', formatDate(asset.created_at));
  addFileFact('Estado', (shown && shown.processing_status) || asset.status || '');
  addFileFact('Versiones', versions.length ? String(versions.length) : '');
  addFileFact('Modificado', formatDate(asset.updated_at));
  addFileFact('Creado', formatDate(asset.created_at));
  block.appendChild(facts);
  return block;
}

export async function loadAssetView(generation: number): Promise<void> {
  disposePlayer?.();
  setDisposePlayer(null);
  gridNode.hidden = true;
  detailNode.hidden = false;
  if (!currentAsset) {
    // Sin video que mostrar no hay detalle posible: la rejilla es el destino
    // correcto, y nunca una ventana vacia.
    setView(projectId ? 'folder' : 'root');
    fallbackToGrid('No se pudo abrir el video. Vuelve a elegirlo en la lista.');
    return;
  }
  const assetId = currentAsset.id;
  const key = `asset:${assetId}`;
  const cached = viewCache.get(key);
  if (!cached || detailNode.dataset.assetId !== assetId) clear(detailNode);

  const responses = await cachedRead(key, async () => {
    const [assetResponse, versionsResponse] = await Promise.all([
      window.api.freeframe.asset(assetId),
      window.api.freeframe.versions(assetId)
    ]);
    return { assetResponse, versionsResponse };
  });
  // Otra carga mas nueva ya va en camino y pintara ella: salir en silencio.
  if (generation !== loadGeneration) return;
  // Mismo turno pero el destino cambio sin pasar por load(): aqui el detalle ya
  // esta vacio y nadie mas va a dibujar, asi que hay que dejar algo visible.
  if (view !== 'asset' || !currentAsset || currentAsset.id !== assetId) {
    fallbackToGrid('El video que estabas viendo ya no está disponible.');
    return;
  }
  const { assetResponse, versionsResponse } = responses;

  if (!assetResponse.ok) {
    report(assetResponse.error);
    detailNode.appendChild(emptyState('No se pudo leer el video.'));
    return;
  }

  const asset = assetResponse.data || currentAsset;
  setCurrentAsset(asset);
  const versions = (versionsResponse.ok && versionsResponse.data) || [];
  viewCache.set(key, { asset, versions });
  report(`${versions.length} ${versions.length === 1 ? 'versión' : 'versiones'}`);

  const selected = previewedVersion(assetId, versions);
  const shownVersion = selected || asset.latest_version || null;
  // La portada del video corresponde a su ultima version; al previsualizar
  // otra no se usa para no mostrar una imagen que no le pertenece.
  const poster = !selected || !asset.latest_version || selected.id === asset.latest_version.id
    ? stableCover(asset.id, asset.thumbnail_url) || ''
    : '';
  const cover = el('div', 'detail-cover');
  const file = (shownVersion && shownVersion.files && shownVersion.files[0]) || {};
  const video = document.createElement('video');
  video.controls = true;
  video.preload = 'metadata';
  video.playsInline = true;
  video.setAttribute('aria-label', selected
    ? `Reproducir ${asset.name}, ${versionLabel(selected).toLowerCase()}`
    : `Reproducir ${asset.name}`);
  if (poster) video.poster = poster;
  cover.appendChild(video);

  const stage = el('div', 'detail-media-stage');
  if (poster) {
    const ambient = document.createElement('img');
    ambient.className = 'detail-media-ambient';
    ambient.src = poster;
    ambient.alt = '';
    ambient.draggable = false;
    ambient.setAttribute('aria-hidden', 'true');
    stage.appendChild(ambient);
  }
  stage.appendChild(cover);
  const content = el('div', 'detail-content');
  const scroll = el('div', 'detail-scroll');
  const information = el('div', 'detail-information');
  information.appendChild(buildVideoDetails(asset, file, '', versions, shownVersion));
  content.append(stage, information);
  scroll.appendChild(content);
  const keepScroll = (): void => { setPendingScrollTop(scroll.scrollTop); };

  const rail = el('aside', 'detail-rail');
  const railActions = el('div', 'detail-rail-actions');
  const versionBtn = el('button', 'detail-action');
  versionBtn.type = 'button';
  versionBtn.append(icon('upload', 'menu-icon'), el('span', 'detail-action-label', 'Nueva versión'));
  versionBtn.addEventListener('click', () => newVersion(asset));
  railActions.appendChild(versionBtn);

  const webUrl = assetWebUrl(asset);
  if (webUrl) {
    const openBtn = el('button', 'detail-action');
    openBtn.type = 'button';
    openBtn.append(icon('external', 'menu-icon'), el('span', 'detail-action-label', 'Abrir en FreeFrame'));
    openBtn.addEventListener('click', () => window.api.freeframe.openRemote(webUrl));
    railActions.appendChild(openBtn);
  }

  rail.append(railActions, buildShareSection(asset, () => load()));

  detailNode.replaceChildren(scroll, rail);
  detailNode.dataset.assetId = assetId;
  const restoredScroll = pendingScrollTop;
  setPendingScrollTop(null);
  scroll.scrollTop = restoredScroll || 0;
  detailNode.scrollTop = 0;
  scroll.addEventListener('scroll', scheduleNavigationSave, { passive: true });
  requestAnimationFrame(() => {
    if (generation === loadGeneration && scroll.isConnected) scroll.scrollTop = restoredScroll || 0;
  });
  saveNavigation();

  const actionsHost = barNode.querySelector<HTMLElement>('.browser-actions');
  const oldMenu = document.querySelector('#remote-asset-menu');
  if (oldMenu) oldMenu.remove();
  document.querySelector('#remote-version-menu')?.remove();
  const versionMenu = buildVersionMenu(asset, versions, selected, keepScroll);
  // Va justo antes de Actualizar, como en el reproductor de Vimeo.
  if (versionMenu && actionsHost) actionsHost.insertBefore(versionMenu, refreshBtn.parentElement === actionsHost ? refreshBtn : null);
  setMenuSeq(menuSeq + 1);
  const menuBtn = el('button', 'mini-btn toolbar-menu-btn');
  menuBtn.id = 'remote-asset-menu';
  menuBtn.type = 'button';
  menuBtn.title = 'Más opciones';
  menuBtn.setAttribute('aria-label', `Opciones de ${asset.name}`);
  menuBtn.appendChild(icon('dots-vertical', 'menu-dots-icon'));
  attachFloatingMenu(menuBtn, assetActions(asset, { includeOpen: false }), `detail-${menuSeq}`);
  if (actionsHost) actionsHost.appendChild(menuBtn);

  const streamResponse = await window.api.freeframe.assetStream(assetId, selected?.id ?? null);
  if (generation !== loadGeneration || view !== 'asset' || currentAsset?.id !== assetId) return;
  const streamUrl = streamResponse.ok ? streamResponse.data?.url || '' : '';
  information.replaceChildren(buildVideoDetails(asset, file, streamUrl, versions, shownVersion));

  const showPlayerError = (message: string): void => {
    const previous = cover.querySelector('.detail-player-error');
    if (previous) previous.remove();
    cover.appendChild(el('p', 'detail-player-error', message));
  };
  if (!streamResponse.ok || !streamResponse.data?.url) {
    showPlayerError(streamResponse.error || 'No se pudo cargar la reproducción.');
  } else {
    try {
      const cleanup = await attachVideoPlayer(video, streamResponse.data.url, undefined, {
        onError: (failure) => showPlayerError(failure.message)
      });
      if (generation !== loadGeneration || view !== 'asset' || currentAsset?.id !== assetId) {
        cleanup();
        return;
      }
      setDisposePlayer(cleanup);
    } catch (cause) {
      showPlayerError(errorMessage(cause, 'No se pudo iniciar la reproducción.'));
    }
  }
}
