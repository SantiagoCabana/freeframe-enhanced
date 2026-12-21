/**
 * Migas de pan de la ubicacion actual.
 */

import { clear, el } from '../../../core/dom.js';
import { attachFloatingMenu } from '../../../core/floating-menu.js';
import { breadcrumbsNode, titleNode } from './dom-refs.js';
import { goToCrumb, locationTitle } from './navigate.js';
import { projectId, trail, view } from './state.js';

export function renderBreadcrumbs(): void {
  clear(breadcrumbsNode);
  titleNode.textContent = locationTitle();
  titleNode.hidden = view !== 'root';

  if (view === 'root' && trail.length === 0) {
    breadcrumbsNode.hidden = true;
    return;
  }
  breadcrumbsNode.hidden = false;

  const root = el('button', 'crumb', 'Mi biblioteca');
  root.type = 'button';
  root.addEventListener('click', () => goToCrumb(-1));
  if (projectId && view !== 'trash') {
    root.classList.add('internal-drop-target');
    root.dataset.internalProjectId = projectId;
    root.dataset.internalFolderId = '';
  }
  breadcrumbsNode.appendChild(root);

  if (view === 'trash') {
    breadcrumbsNode.appendChild(el('span', 'crumb-separator', '›'));
    // La papelera es global: no pertenece al proyecto de origen.
    const trash = el('button', 'crumb is-current', 'Papelera');
    trash.type = 'button';
    trash.disabled = true;
    breadcrumbsNode.appendChild(trash);
    return;
  }

  const available = breadcrumbsNode.clientWidth || 640;
  const keepProject = available >= 520;
  const visibleIndexes = new Set<number>();
  if (trail.length <= 3) {
    trail.forEach((_, index) => visibleIndexes.add(index));
  } else {
    if (keepProject) visibleIndexes.add(0);
    visibleIndexes.add(trail.length - 2);
    visibleIndexes.add(trail.length - 1);
  }
  const hiddenIndexes = trail.map((_, index) => index).filter((index) => !visibleIndexes.has(index));

  let hiddenRendered = false;
  trail.forEach((step, index) => {
    if (!visibleIndexes.has(index)) {
      if (hiddenRendered) return;
      hiddenRendered = true;
      breadcrumbsNode.appendChild(el('span', 'crumb-separator', '›'));
      const more = el('button', 'crumb-ellipsis', '…');
      more.type = 'button';
      more.title = 'Mostrar carpetas intermedias';
      more.setAttribute('aria-label', 'Mostrar carpetas intermedias');
      attachFloatingMenu(more, hiddenIndexes.map((hiddenIndex) => ({
        label: trail[hiddenIndex]!.name,
        run: () => goToCrumb(hiddenIndex)
      })), 'breadcrumbs');
      breadcrumbsNode.appendChild(more);
      return;
    }
    breadcrumbsNode.appendChild(el('span', 'crumb-separator', '›'));
    const last = index === trail.length - 1;
    const node = el('button', last ? 'crumb is-current' : 'crumb', step.name);
    node.type = 'button';
    if (last) node.disabled = true;
    node.addEventListener('click', () => goToCrumb(index));
    breadcrumbsNode.appendChild(node);
  });
}

const breadcrumbResizeObserver = typeof ResizeObserver === 'undefined'
  ? null
  : new ResizeObserver(() => {
    if (!breadcrumbsNode.hidden) renderBreadcrumbs();
  });
breadcrumbResizeObserver?.observe(breadcrumbsNode);
