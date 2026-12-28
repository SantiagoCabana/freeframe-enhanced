'use strict';

// Dialogos propios para pedir texto, elegir una opcion o confirmar.
//
// Electron no admite el diálogo nativo para pedir texto: llamarlo lanza
// "prompt() is and will not be supported." y corta el flujo sin aviso.
// La confirmación nativa funciona, pero es bloqueante y no combina con el tema.
// Por eso todo pasa por estos dialogos, que devuelven una promesa.

import { el } from './dom.js';

interface CurrentDialog {
  backdrop: HTMLElement;
  resolve: (value: unknown) => void;
  onKeydown: (event: KeyboardEvent) => void;
  cancelValue: unknown;
}

interface ChoiceOption {
  label?: string;
  value?: unknown;
  separator?: boolean;
  heading?: string;
  disabled?: boolean;
}

let current: CurrentDialog | null = null;

function teardown(result: unknown): void {
  if (!current) return;
  const { backdrop, resolve, onKeydown } = current;
  document.removeEventListener('keydown', onKeydown, true);
  backdrop.remove();
  current = null;
  resolve(result);
}

// Cancelar siempre resuelve con el valor neutro del dialogo (null o false),
// nunca rechaza: quien llama solo tiene que chequear el resultado.
export function closeDialog(): void {
  if (current) teardown(current.cancelValue);
}

export function isDialogOpen(): boolean {
  return Boolean(current);
}

function buildShell<T>({ title, message, wide, cancelValue, resolve }: {
  title: string;
  message: string;
  wide: boolean;
  cancelValue: T;
  resolve: (value: T) => void;
}): { backdrop: HTMLElement; body: HTMLElement; footer: HTMLElement } {
  const backdrop = el('div', 'modal-backdrop');
  backdrop.id = 'prompt-modal';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');

  const dialog = el('div', wide ? 'prompt-dialog is-wide' : 'prompt-dialog');

  const header = el('div', 'prompt-header');
  const heading = el('h2', null, title || '');
  heading.id = 'prompt-title';
  header.appendChild(heading);
  const closeBtn = el('button', 'icon-btn', '✕');
  closeBtn.type = 'button';
  closeBtn.id = 'prompt-close';
  closeBtn.title = 'Cerrar';
  header.appendChild(closeBtn);
  dialog.appendChild(header);

  backdrop.setAttribute('aria-labelledby', 'prompt-title');

  const body = el('div', 'prompt-body');
  if (message) body.appendChild(el('p', 'prompt-message', message));
  dialog.appendChild(body);

  const footer = el('div', 'prompt-footer');
  dialog.appendChild(footer);

  backdrop.appendChild(dialog);

  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      teardown(cancelValue);
    }
  };

  current = {
    backdrop,
    resolve: (value) => resolve(value as T),
    onKeydown,
    cancelValue
  };
  document.addEventListener('keydown', onKeydown, true);
  closeBtn.addEventListener('click', () => teardown(cancelValue));
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) teardown(cancelValue);
  });

  document.body.appendChild(backdrop);
  return { backdrop, body, footer };
}

function addCancelButton(footer: HTMLElement, label: string, cancelValue: unknown): HTMLButtonElement {
  const button = el('button', 'mini-btn', label || 'Cancelar');
  button.type = 'button';
  button.id = 'prompt-cancel';
  button.addEventListener('click', () => teardown(cancelValue));
  footer.appendChild(button);
  return button;
}

// Pide un texto. Resuelve con el texto recortado, o null si se cancela.
export function askText({
  title = 'Escribe un valor',
  message = '',
  label = '',
  value = '',
  placeholder = '',
  confirmLabel = 'Aceptar',
  cancelLabel = 'Cancelar',
  multiline = false,
  required = true,
  maxLength = 255,
  busyLabel = 'Comprobando…',
  validate
}: {
  title?: string; message?: string; label?: string; value?: string; placeholder?: string;
  confirmLabel?: string; cancelLabel?: string; multiline?: boolean; required?: boolean; maxLength?: number;
  busyLabel?: string;
  /**
   * Comprobacion antes de cerrar. Devuelve el texto del error, o null si el
   * valor sirve; mientras tanto el dialogo sigue abierto y no se puede enviar
   * dos veces.
   */
  validate?: (text: string) => Promise<string | null>;
} = {}): Promise<string | null> {
  closeDialog();
  return new Promise<string | null>((resolve) => {
    const { body, footer } = buildShell({ title, message, wide: multiline, cancelValue: null, resolve });

    const field = el('label', 'field');
    if (label) field.appendChild(el('span', null, label));
    const input: HTMLInputElement | HTMLTextAreaElement = multiline ? el('textarea') : el('input');
    input.id = 'prompt-input';
    if (input instanceof HTMLInputElement) input.type = 'text';
    if (input instanceof HTMLTextAreaElement) input.rows = 4;
    input.value = value || '';
    input.placeholder = placeholder || '';
    if (maxLength) input.maxLength = maxLength;
    field.appendChild(input);
    body.appendChild(field);

    const error = el('p', 'form-error');
    error.hidden = true;
    body.appendChild(error);

    addCancelButton(footer, cancelLabel, null);
    const accept = el('button', 'mini-btn settings-save', confirmLabel);
    accept.type = 'button';
    accept.id = 'prompt-accept';
    footer.appendChild(accept);

    let checking = false;
    const submit = async () => {
      if (checking) return;
      const text = input.value.trim();
      if (required && !text) {
        error.textContent = 'Escribe un valor para continuar.';
        error.hidden = false;
        input.focus();
        return;
      }
      if (validate) {
        checking = true;
        accept.disabled = true;
        accept.textContent = busyLabel;
        error.hidden = true;
        let problem: string | null;
        try { problem = await validate(text); }
        catch (caught) { problem = caught instanceof Error ? caught.message : String(caught); }
        checking = false;
        accept.disabled = false;
        accept.textContent = confirmLabel;
        if (!input.isConnected) return;
        if (problem) {
          error.textContent = problem;
          error.hidden = false;
          input.focus();
          return;
        }
      }
      teardown(text);
    };

    accept.addEventListener('click', () => { void submit(); });
    // En el campo de una linea, Enter confirma; en el multilinea sirve para saltar de renglon.
    input.addEventListener('keydown', (event: Event) => {
      if (event instanceof KeyboardEvent && event.key === 'Enter' && !multiline) {
        event.preventDefault();
        void submit();
      }
    });

    input.focus();
    input.select();
  });
}

// Muestra una lista de opciones. Resuelve con el value elegido, o null si se cancela.
export function askChoice({
  title = 'Elige una opción',
  message = '',
  options = [],
  selected = null,
  cancelLabel = 'Cancelar',
  emptyMessage = 'No hay opciones disponibles.'
}: {
  title?: string; message?: string; options?: ChoiceOption[]; selected?: unknown;
  cancelLabel?: string; emptyMessage?: string;
} = {}): Promise<unknown | null> {
  closeDialog();
  return new Promise<unknown | null>((resolve) => {
    const { body, footer } = buildShell({ title, message, wide: true, cancelValue: null, resolve });

    if (!options.length) {
      body.appendChild(el('p', 'choice-hint', emptyMessage));
    } else {
      const list = el('div', 'choice-list');
      list.id = 'prompt-choices';
      for (const option of options) {
        if (option.separator) {
          list.appendChild(el('div', 'choice-separator'));
          continue;
        }
        if (option.heading) {
          list.appendChild(el('p', 'choice-heading', option.heading));
          continue;
        }
        const item = el('button', 'choice-item', option.label);
        item.type = 'button';
        item.dataset.value = String(option.value);
        if (option.disabled) item.disabled = true;
        if (selected !== null && String(option.value) === String(selected)) {
          item.classList.add('is-selected');
        }
        item.addEventListener('click', () => teardown(option.value));
        list.appendChild(item);
      }
      body.appendChild(list);
    }

    addCancelButton(footer, cancelLabel, null);
  });
}

// Aviso de un solo boton. Para lo que el usuario debe leer, no decidir.
export function alertDialog({
  title = 'Aviso',
  message = '',
  confirmLabel = 'Entendido'
}: { title?: string; message?: string; confirmLabel?: string } = {}): Promise<void> {
  closeDialog();
  return new Promise<void>((resolve) => {
    const { footer } = buildShell<void>({ title, message, wide: false, cancelValue: undefined, resolve });
    const accept = el('button', 'mini-btn settings-save', confirmLabel);
    accept.type = 'button';
    accept.id = 'prompt-accept';
    accept.addEventListener('click', () => teardown(undefined));
    footer.appendChild(accept);
    accept.focus();
  });
}

// Confirmacion propia. Resuelve true si se acepta, false en cualquier otro caso.
export function confirmDialog({
  title = '¿Confirmas?',
  message = '',
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  danger = false
}: {
  title?: string; message?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean;
} = {}): Promise<boolean> {
  closeDialog();
  return new Promise<boolean>((resolve) => {
    const { footer } = buildShell({ title, message, wide: false, cancelValue: false, resolve });

    addCancelButton(footer, cancelLabel, false);
    const accept = el('button', danger ? 'mini-btn mini-danger' : 'mini-btn settings-save', confirmLabel);
    accept.type = 'button';
    accept.id = 'prompt-accept';
    accept.addEventListener('click', () => teardown(true));
    footer.appendChild(accept);
    accept.focus();
  });
}
