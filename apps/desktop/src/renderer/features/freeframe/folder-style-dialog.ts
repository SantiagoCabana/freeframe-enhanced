'use strict';

import { el } from '../../core/dom.js';
import { icon } from '../../core/icons.js';

const DEFAULT_COLOR = '#78909C';
const HEX = /^#[0-9a-f]{6}$/i;

interface Hsv { h: number; s: number; v: number }

export function normalizeFolderColor(value: unknown): string {
  return HEX.test(String(value || '')) ? String(value).toUpperCase() : DEFAULT_COLOR;
}

function mix(hex: string, target: readonly [number, number, number], weight: number): string {
  const source = normalizeFolderColor(hex);
  const channels = [1, 3, 5].map((offset) => parseInt(source.slice(offset, offset + 2), 16));
  const mixed = channels.map((channel, index) => Math.round(channel * weight + target[index]! * (1 - weight)));
  return `#${mixed.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

function channels(hex: string): [number, number, number] {
  const value = normalizeFolderColor(hex);
  return [1, 3, 5].map((offset) => parseInt(value.slice(offset, offset + 2), 16)) as [number, number, number];
}

function relativeLuminance(hex: string): number {
  const linear = channels(hex).map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722;
}

export function applyFolderColorStyles(node: HTMLElement | null | undefined, color: unknown): void {
  if (!node) return;
  const tokens = folderColorTokens(color);
  for (const [name, value] of Object.entries(tokens)) node.style.setProperty(name, value);
}

export function folderColorTokens(color: unknown): Record<string, string> {
  const base = normalizeFolderColor(color);
  const light = relativeLuminance(base) > 0.58;
  return {
    '--folder-base': base,
    '--folder-surface': base,
    '--folder-border': mix(base, light ? [0, 0, 0] : [255, 255, 255], 0.72),
    '--folder-ink': light ? '#172126' : '#FFFFFF',
    '--folder-icon': light ? mix(base, [0, 0, 0], 0.58) : base,
    '--folder-hover': mix(base, light ? [0, 0, 0] : [255, 255, 255], 0.9)
  };
}

function hexToHsv(hex: string): Hsv {
  const value = normalizeFolderColor(hex);
  const r = parseInt(value.slice(1, 3), 16) / 255;
  const g = parseInt(value.slice(3, 5), 16) / 255;
  const b = parseInt(value.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  if (delta) {
    if (max === r) h = 60 * (((g - b) / delta) % 6);
    else if (max === g) h = 60 * ((b - r) / delta + 2);
    else h = 60 * ((r - g) / delta + 4);
  }
  if (h < 0) h += 360;
  return { h, s: max ? delta / max : 0, v: max };
}

function hsvToHex({ h, s, v }: Hsv): string {
  const chroma = v * s;
  const x = chroma * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - chroma;
  let rgb: number[];
  if (h < 60) rgb = [chroma, x, 0];
  else if (h < 120) rgb = [x, chroma, 0];
  else if (h < 180) rgb = [0, chroma, x];
  else if (h < 240) rgb = [0, x, chroma];
  else if (h < 300) rgb = [x, 0, chroma];
  else rgb = [chroma, 0, x];
  return `#${rgb.map((channel) => Math.round((channel + m) * 255).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

export function openFolderStyleDialog({ name = 'Carpeta', color = DEFAULT_COLOR }: { name?: string; color?: string } = {}): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    let hsv = hexToHsv(color);
    const backdrop = el('div', 'modal-backdrop');
    backdrop.id = 'folder-style-modal';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');

    const dialog = el('section', 'folder-style-dialog');
    const header = el('header', 'prompt-header');
    header.appendChild(el('h2', null, `Estilo - ${name}`));
    const close = el('button', 'icon-btn', '✕');
    close.type = 'button';
    close.setAttribute('aria-label', 'Cerrar');
    header.appendChild(close);

    const body = el('div', 'folder-style-body');
    const preview = el('div', 'folder-style-preview');
    preview.appendChild(icon('folder', 'folder-style-preview-icon'));

    const palette = el('div', 'folder-color-palette');
    palette.setAttribute('role', 'slider');
    palette.setAttribute('aria-label', 'Saturación y brillo');
    palette.tabIndex = 0;
    const marker = el('span', 'folder-color-marker');
    palette.appendChild(marker);

    const hue = document.createElement('input');
    hue.type = 'range';
    hue.min = '0';
    hue.max = '359';
    hue.step = '1';
    hue.className = 'folder-color-hue';
    hue.setAttribute('aria-label', 'Tono');

    const text = document.createElement('input');
    text.type = 'text';
    text.maxLength = 7;
    text.className = 'folder-color-hex';
    text.setAttribute('aria-label', 'Código hexadecimal');
    const error = el('p', 'form-error', 'Escribe un color hexadecimal válido, por ejemplo #78909C.');
    error.hidden = true;
    body.append(preview, palette, hue, text, error);

    const footer = el('footer', 'prompt-footer');
    const cancel = el('button', 'mini-btn', 'Cancelar');
    cancel.type = 'button';
    const save = el('button', 'mini-btn settings-save', 'Guardar');
    save.type = 'button';
    footer.append(cancel, save);
    dialog.append(header, body, footer);
    backdrop.appendChild(dialog);

    const paint = ({ syncText = true }: { syncText?: boolean } = {}): void => {
      const selected = hsvToHex(hsv);
      applyFolderColorStyles(preview, selected);
      palette.style.setProperty('--palette-hue', `hsl(${Math.round(hsv.h)} 100% 50%)`);
      marker.style.left = `${hsv.s * 100}%`;
      marker.style.top = `${(1 - hsv.v) * 100}%`;
      hue.value = String(Math.round(hsv.h));
      if (syncText) text.value = selected;
      error.hidden = true;
    };

    const pick = (event: PointerEvent): void => {
      const rect = palette.getBoundingClientRect();
      hsv.s = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
      hsv.v = 1 - Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
      paint();
    };
    const drag = (event: PointerEvent): void => { if (palette.hasPointerCapture(event.pointerId)) pick(event); };

    const finish = (result: string | null): void => {
      document.removeEventListener('keydown', keydown, true);
      backdrop.remove();
      resolve(result);
    };
    const keydown = (event: KeyboardEvent): void => { if (event.key === 'Escape') finish(null); };
    close.addEventListener('click', () => finish(null));
    cancel.addEventListener('click', () => finish(null));
    backdrop.addEventListener('click', (event) => { if (event.target === backdrop) finish(null); });
    palette.addEventListener('pointerdown', (event) => {
      palette.setPointerCapture(event.pointerId);
      pick(event);
    });
    palette.addEventListener('pointermove', drag);
    hue.addEventListener('input', () => { hsv.h = Number(hue.value); paint(); });
    text.addEventListener('input', () => {
      const value = text.value.trim();
      if (HEX.test(value)) {
        hsv = hexToHsv(value);
        paint({ syncText: false });
      }
      error.hidden = true;
    });
    text.addEventListener('blur', () => {
      if (HEX.test(text.value.trim())) text.value = normalizeFolderColor(text.value.trim());
    });
    save.addEventListener('click', () => {
      if (!HEX.test(text.value.trim())) { error.hidden = false; text.focus(); return; }
      finish(normalizeFolderColor(text.value.trim()));
    });

    document.addEventListener('keydown', keydown, true);
    document.body.appendChild(backdrop);
    paint();
  });
}
