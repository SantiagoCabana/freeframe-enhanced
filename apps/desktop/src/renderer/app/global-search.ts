'use strict';

import type { AssetSearchResult } from '../../shared/contracts/index.js';
import * as router from './router.js';
import * as uploadsView from '../features/freeframe/uploads.view.js';
import { byId, clear, el } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { dropdownClosed, openDropdown, registerDropdown, type DropdownCloseReason } from '../core/dropdowns.js';

const root = byId<HTMLElement>('global-search');
const input = byId<HTMLInputElement>('global-search-input');
const clearBtn = byId<HTMLButtonElement>('global-search-clear');
const resultsNode = byId<HTMLElement>('global-search-results');
const iconHost = byId<HTMLElement>('global-search-icon');
let timer: number | null = null;
let generation = 0;
let results: AssetSearchResult[] = [];
let activeIndex = -1;

function close(reason: DropdownCloseReason = 'switch'): void {
  cancelPending();
  generation += 1;
  resultsNode.hidden = true;
  input.setAttribute('aria-expanded', 'false');
  input.removeAttribute('aria-activedescendant');
  activeIndex = -1;
  dropdownClosed('global-search');
  if (reason === 'escape') input.focus();
}

function cancelPending(): void {
  if (timer !== null) {
    window.clearTimeout(timer);
    timer = null;
  }
}

function setActive(index: number): void {
  if (!results.length) return;
  activeIndex = (index + results.length) % results.length;
  const options = Array.from(resultsNode.querySelectorAll<HTMLElement>('[role="option"]'));
  options.forEach((option, position) => {
    const selected = position === activeIndex;
    option.classList.toggle('is-active', selected);
    option.setAttribute('aria-selected', String(selected));
  });
  const active = options[activeIndex];
  if (active) {
    input.setAttribute('aria-activedescendant', active.id);
    active.scrollIntoView({ block: 'nearest' });
  }
}

async function choose(result: AssetSearchResult): Promise<void> {
  close();
  input.value = '';
  clearBtn.hidden = true;
  results = [];
  clear(resultsNode);
  router.show('remote');
  await uploadsView.openSearchResult(result);
}

function render(next: AssetSearchResult[], message = ''): void {
  openDropdown('global-search');
  results = next;
  activeIndex = -1;
  clear(resultsNode);
  if (!next.length) {
    resultsNode.appendChild(el('p', 'global-search-empty', message || 'No se encontraron resultados.'));
  } else {
    next.forEach((result, index) => {
      const button = el('button', 'global-search-result');
      button.type = 'button';
      button.id = `global-search-result-${index}`;
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', 'false');
      const media = el('span', 'global-search-result-icon');
      media.appendChild(icon(result.kind === 'video' ? 'play' : 'folder'));
      const copy = el('span', 'global-search-result-copy');
      copy.append(
        el('strong', 'global-search-result-name', result.name),
        el('span', 'global-search-result-path', [result.project_name, result.folder_name].filter(Boolean).join(' / '))
      );
      button.append(media, copy);
      button.addEventListener('mousemove', () => setActive(index));
      button.addEventListener('click', () => { void choose(result); });
      resultsNode.appendChild(button);
    });
  }
  resultsNode.hidden = false;
  input.setAttribute('aria-expanded', 'true');
}

async function search(query: string): Promise<void> {
  timer = null;
  const request = ++generation;
  const response = await window.api.freeframe.search(query);
  if (request !== generation || input.value.trim() !== query) return;
  if (!response.ok) render([], response.error || 'No se pudo buscar en FreeFrame.');
  else render(response.data || []);
}

export function init(): void {
  registerDropdown('global-search', close);
  iconHost.replaceChildren(icon('search'));
  clearBtn.replaceChildren(icon('close'));
  input.addEventListener('input', () => {
    const query = input.value.trim();
    clearBtn.hidden = !query;
    cancelPending();
    if (query.length < 2) { close(); return; }
    timer = window.setTimeout(() => { void search(query); }, 250);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive(activeIndex + 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(activeIndex - 1); }
    else if (event.key === 'Enter' && activeIndex >= 0 && results[activeIndex]) {
      event.preventDefault(); void choose(results[activeIndex]!);
    }
  });
  clearBtn.addEventListener('click', () => {
    input.value = ''; clearBtn.hidden = true; close(); input.focus();
  });
  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Node) || !root.contains(event.target)) close();
  });
}
