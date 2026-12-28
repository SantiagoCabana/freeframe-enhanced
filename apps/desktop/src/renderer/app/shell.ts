'use strict';

import { byId } from '../core/dom.js';
import { dropdownClosed, openDropdown, registerDropdown, type DropdownCloseReason } from '../core/dropdowns.js';
import { getActiveTab } from './router.js';

const toolsBtn = byId<HTMLButtonElement>('tools-btn');
const toolsMenu = byId<HTMLElement>('tools-menu');
const trashButton = byId<HTMLButtonElement>('tools-trash');
const serverButton = byId<HTMLButtonElement>('tools-server');
const libraryButton = byId<HTMLButtonElement>('tab-remote');

function closeTools(reason: DropdownCloseReason = 'switch'): void {
  toolsMenu.hidden = true;
  toolsBtn.setAttribute('aria-expanded', 'false');
  dropdownClosed('tools');
  if (reason === 'escape') toolsBtn.focus();
}

export function init(): void {
  registerDropdown('tools', closeTools);
  toolsBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    const show = toolsMenu.hidden;
    if (show) {
      openDropdown('tools');
      toolsMenu.hidden = false;
      toolsBtn.setAttribute('aria-expanded', 'true');
      toolsMenu.querySelector<HTMLButtonElement>('button')?.focus();
    } else closeTools();
  });

  toolsMenu.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('button')) closeTools();
  });
  trashButton.addEventListener('click', () => {
    if (getActiveTab() !== 'remote') libraryButton.click();
    queueMicrotask(() => document.dispatchEvent(new CustomEvent('library:open-trash')));
  });
  serverButton.addEventListener('click', () => {
    if (getActiveTab() !== 'remote') libraryButton.click();
    queueMicrotask(() => document.dispatchEvent(new CustomEvent('library:configure-server')));
  });
  libraryButton.addEventListener('click', () => {
    closeTools();
    if (getActiveTab() === 'remote') document.dispatchEvent(new CustomEvent('library:go-home'));
  });
  document.addEventListener('click', () => closeTools());
}
