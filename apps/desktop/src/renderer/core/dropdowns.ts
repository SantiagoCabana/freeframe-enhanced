'use strict';

export type DropdownCloseReason = 'switch' | 'escape' | 'navigation' | 'modal';

type DropdownCloser = (reason: DropdownCloseReason) => void;

const closers = new Map<string, DropdownCloser>();
let activeKey: string | null = null;

export function registerDropdown(key: string, close: DropdownCloser): () => void {
  closers.set(key, close);
  return () => {
    if (closers.get(key) === close) closers.delete(key);
    if (activeKey === key) activeKey = null;
  };
}

export function openDropdown(key: string): void {
  for (const [candidate, close] of closers) {
    if (candidate !== key) close('switch');
  }
  activeKey = key;
}

export function dropdownClosed(key: string): void {
  if (activeKey === key) activeKey = null;
}

export function closeAllDropdowns(reason: DropdownCloseReason = 'navigation'): void {
  for (const close of closers.values()) close(reason);
  activeKey = null;
}

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !activeKey) return;
  const key = activeKey;
  closers.get(key)?.('escape');
  dropdownClosed(key);
});
