'use strict';

/**
 * Ayudas minimas de DOM.
 * Todo se construye con createElement y textContent: nunca innerHTML con
 * datos, porque los nombres de archivo los elige el usuario y podrian
 * contener marcado.
 */

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string | null,
  text?: string | number | null
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`No existe el elemento #${id}.`);
  return node as T;
}

/** Vacia un contenedor sin recurrir a innerHTML. */
export function clear(node: Node): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/** Mensaje centrado para listas vacias o errores de carga. */
export function emptyState(message: string): HTMLParagraphElement {
  return el('p', 'empty-hint', message);
}
