/**
 * Videos recientes en la raiz de la biblioteca.
 *
 * El orden lo decide la API: un video sube al principio cada vez que una de
 * sus versiones termina de procesarse, aunque el video sea antiguo.
 */

import type { RecentVideoSummary } from '../../../../shared/contracts/index.js';
import { el } from '../../../core/dom.js';
import { formatDate } from '../../../core/format.js';
import { stableCover } from './covers.js';
import { openSearchResult } from './navigate.js';
import { account, view } from './state.js';

const PAGE_SIZE = 20;
const MAX_ITEMS = 500;
const SKELETON_CARDS = 6;

let active: { reload: () => void; update: () => void } | null = null;

/** Vuelve a pedir la barra visible, por ejemplo tras subir o publicar. */
export function refreshRecent(): void { active?.reload(); }
window.addEventListener('resize', () => active?.update());

function versionLabel(item: RecentVideoSummary): string {
  const number = item.latest_version?.version_number;
  const date = formatDate(item.activity_at);
  return number ? `Versión ${number} · ${date}` : date;
}

export function createRecentSection(): { section: HTMLElement; start: () => void } {
  const section = el('section', 'recent-section');
  section.setAttribute('aria-labelledby', 'recent-title');
  const heading = el('div', 'recent-heading');
  const title = el('h2', 'recent-title', 'Recientes');
  title.id = 'recent-title';
  heading.appendChild(title);
  const controls = el('div', 'recent-controls');
  const previous = el('button', 'mini-btn recent-arrow', '‹');
  const next = el('button', 'mini-btn recent-arrow', '›');
  previous.type = 'button';
  next.type = 'button';
  previous.title = 'Retroceder';
  next.title = 'Avanzar';
  previous.setAttribute('aria-label', 'Retroceder en videos recientes');
  next.setAttribute('aria-label', 'Avanzar en videos recientes');
  controls.append(previous, next);
  heading.appendChild(controls);
  // Solo se usa para avisar de una lista vacia o de un error: mientras carga
  // se muestran tarjetas provisionales y la seccion no cambia de alto.
  const message = el('p', 'recent-message');
  message.setAttribute('aria-live', 'polite');
  message.hidden = true;
  const strip = el('div', 'recent-strip');
  strip.tabIndex = 0;
  strip.setAttribute('role', 'list');
  strip.setAttribute('aria-label', 'Videos recientes');
  section.append(heading, message, strip);

  const sessionEmail = account.session?.email;
  let revision = 0;
  let offset = 0;
  let hasMore = true;
  let loading = false;
  const seen = new Set<string>();

  // Una respuesta solo se dibuja si la barra sigue en pantalla, con la misma
  // cuenta y sin que otra recarga haya empezado despues.
  const valid = (requestRevision: number): boolean => section.isConnected && view === 'root'
    && account.loggedIn && account.session?.email === sessionEmail && revision === requestRevision;

  const update = (): void => {
    previous.disabled = strip.scrollLeft <= 1;
    const atEnd = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 1;
    next.disabled = loading || (!hasMore && atEnd);
  };

  const cardFor = (item: RecentVideoSummary): HTMLElement => {
    const wrapper = el('div', 'recent-item');
    wrapper.setAttribute('role', 'listitem');
    const card = el('button', 'recent-card');
    card.type = 'button';
    card.dataset.assetId = item.id;
    card.title = `${item.name} · ${item.project_name}`;
    const cover = el('div', 'recent-cover');
    cover.appendChild(el('span', 'recent-cover-fallback', '▶'));
    const coverUrl = stableCover(item.id, item.thumbnail_url);
    if (coverUrl) {
      const image = document.createElement('img');
      image.src = coverUrl;
      image.alt = '';
      image.loading = 'lazy';
      image.addEventListener('error', () => image.remove());
      cover.appendChild(image);
    }
    card.append(cover,
      el('span', 'recent-name', item.name),
      el('span', 'recent-meta', item.project_name),
      el('span', 'recent-meta', versionLabel(item)));
    card.addEventListener('click', () => {
      void openSearchResult({
        kind: 'video',
        id: item.id,
        name: item.name,
        project_id: item.project_id || '',
        project_name: item.project_name,
        folder_id: item.folder_id || null,
        ...(item.status ? { status: item.status } : {}),
        ...(item.updated_at ? { updated_at: item.updated_at } : {})
      });
    });
    wrapper.appendChild(card);
    return wrapper;
  };

  const skeletonCard = (): HTMLElement => {
    const wrapper = el('div', 'recent-item recent-skeleton');
    wrapper.setAttribute('aria-hidden', 'true');
    const card = el('div', 'recent-card');
    card.append(
      el('div', 'skeleton-cover recent-skeleton-cover'),
      el('span', 'skeleton-line skeleton-title recent-skeleton-line'),
      el('span', 'skeleton-line skeleton-meta recent-skeleton-line'),
      el('span', 'skeleton-line skeleton-meta recent-skeleton-line'));
    wrapper.appendChild(card);
    return wrapper;
  };

  const loadPage = async (): Promise<void> => {
    if (loading || !hasMore) return;
    const requestRevision = revision;
    loading = true;
    const skeletons = Array.from({ length: SKELETON_CARDS }, skeletonCard);
    strip.append(...skeletons);
    strip.setAttribute('aria-busy', 'true');
    update();
    try {
      const response = await window.api.freeframe.recentVideos(offset, PAGE_SIZE);
      if (!valid(requestRevision)) return;
      if (!response.ok || !response.data) {
        message.textContent = response.error || 'No se pudieron cargar los videos recientes.';
        message.hidden = false;
        hasMore = false;
        return;
      }
      const page = response.data;
      offset += page.length;
      for (const item of page) {
        // Al paginar por fecha, un video que recibe una version nueva entre
        // dos paginas puede volver a aparecer: se muestra una sola vez.
        if (!item.project_id || seen.has(item.id)) continue;
        seen.add(item.id);
        strip.appendChild(cardFor(item));
      }
      hasMore = page.length === PAGE_SIZE && offset < MAX_ITEMS;
      message.hidden = seen.size > 0;
      if (!seen.size) message.textContent = 'Todavía no hay videos recientes.';
    } catch {
      if (valid(requestRevision)) {
        message.textContent = 'No se pudieron cargar los videos recientes.';
        message.hidden = false;
        hasMore = false;
      }
    } finally {
      for (const skeleton of skeletons) skeleton.remove();
      if (revision === requestRevision) {
        strip.removeAttribute('aria-busy');
        loading = false;
        update();
      }
    }
  };

  const reload = (): void => {
    if (!section.isConnected || view !== 'root') return;
    revision += 1;
    offset = 0;
    hasMore = true;
    loading = false;
    seen.clear();
    strip.replaceChildren();
    message.textContent = '';
    message.hidden = true;
    void loadPage();
  };

  // El CSS elige movimiento suave o inmediato segun prefers-reduced-motion.
  previous.addEventListener('click', () => strip.scrollBy({ left: -strip.clientWidth * 0.8 }));
  next.addEventListener('click', async () => {
    if (strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 2 && hasMore) await loadPage();
    if (section.isConnected) strip.scrollBy({ left: strip.clientWidth * 0.8 });
  });
  strip.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight') { event.preventDefault(); next.click(); }
    if (event.key === 'ArrowLeft') { event.preventDefault(); previous.click(); }
  });
  strip.addEventListener('scroll', () => {
    update();
    if (hasMore && !loading && strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - strip.clientWidth * 0.5) {
      void loadPage();
    }
  }, { passive: true });
  update();
  return {
    section,
    start: () => {
      active = { reload, update };
      reload();
    }
  };
}
