'use strict';

type ThemeChoice = 'light' | 'dark';

const KEY = 'ui.theme';
let choice: ThemeChoice = 'light';
let initialized = false;

function validTheme(value: unknown): value is ThemeChoice {
  return value === 'light' || value === 'dark';
}

function apply(): void {
  document.documentElement.dataset.theme = choice;
  document.documentElement.dataset.themeChoice = choice;
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-theme-choice]')) {
    const active = button.dataset.themeChoice === choice;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  }
}

function setChoice(next: ThemeChoice, persist: boolean): void {
  choice = next;
  apply();
  if (persist) void window.api.preferences.set(KEY, next);
}

// La primera ejecución es clara; después se restaura la última elección.
apply();

export async function init(): Promise<void> {
  const stored = await window.api.preferences.get(KEY, 'light');
  const restored = validTheme(stored?.data) ? stored.data : 'light';
  setChoice(restored, false);
  if (stored?.data === 'system') void window.api.preferences.set(KEY, 'light');
  if (initialized) return;
  initialized = true;
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-theme-choice]')) {
    button.addEventListener('click', () => {
      const next = button.dataset.themeChoice;
      if (validTheme(next)) setChoice(next, true);
    });
  }
}

export function currentTheme(): ThemeChoice { return choice; }

export function chooseTheme(next: ThemeChoice): void { setChoice(next, true); }
