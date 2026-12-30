'use strict';

const NS = 'http://www.w3.org/2000/svg';

const PATHS = {
  folder: ['M3 6.5A2.5 2.5 0 0 1 5.5 4H10l2 2h6.5A2.5 2.5 0 0 1 21 8.5v8A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5z'],
  video: ['M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v13a2.5 2.5 0 0 1-2.5 2h-11A2.5 2.5 0 0 1 4 18.5z', 'M10 8v8l6-4z'],
  link: ['M10.5 13.5a4 4 0 0 0 5.66 0l2.34-2.34a4 4 0 0 0-5.66-5.66L11.5 6.84', 'M13.5 10.5a4 4 0 0 0-5.66 0L5.5 12.84a4 4 0 0 0 5.66 5.66l1.34-1.34'],
  edit: ['M4 20h4l11-11-4-4L4 16z', 'M13.5 6.5l4 4'],
  move: ['M12 3v18M3 12h18', 'M8 7l4-4 4 4M8 17l4 4 4-4M7 8l-4 4 4 4M17 8l4 4-4 4'],
  upload: ['M12 16V4M7 9l5-5 5 5', 'M5 20h14'],
  download: ['M12 4v12M7 11l5 5 5-5', 'M5 20h14'],
  'cloud-upload': ['M7 18H5.5A3.5 3.5 0 0 1 5 11a6.5 6.5 0 0 1 12.55-1.9A4.5 4.5 0 0 1 18.5 18H17', 'M12 19V11M8.5 14.5 12 11l3.5 3.5'],
  trash: ['M4 7h16M9 7V4h6v3M7 7l1 14h8l1-14'],
  star: ['M12 3.5l2.65 5.37 5.93.86-4.29 4.18 1.01 5.9L12 17.02 6.7 19.8l1.01-5.9-4.29-4.18 5.93-.86z'],
  dots: ['M5 12h.01M12 12h.01M19 12h.01'],
  'dots-vertical': [
    'M12 3.25a1.75 1.75 0 1 1 0 3.5 1.75 1.75 0 0 1 0-3.5z',
    'M12 10.25a1.75 1.75 0 1 1 0 3.5 1.75 1.75 0 0 1 0-3.5z',
    'M12 17.25a1.75 1.75 0 1 1 0 3.5 1.75 1.75 0 0 1 0-3.5z'
  ],
  refresh: ['M20 6v5h-5M4 18v-5h5', 'M18.5 10a7 7 0 0 0-12-3L4 11M5.5 14a7 7 0 0 0 12 3l2.5-4'],
  copy: ['M9 9h11v11H9z', 'M4 15V4h11'],
  eye: ['M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z', 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z'],
  lock: ['M6 10h12v10H6z', 'M8 10V7a4 4 0 0 1 8 0v3'],
  restore: ['M4 8v5h5', 'M5.5 13a7 7 0 1 0 1.8-6.7L4 9'],
  palette: ['M12 3a9 9 0 0 0 0 18h1.4a2 2 0 0 0 1.6-3.2 2.4 2.4 0 0 1 1.9-3.8H19a2 2 0 0 0 2-2 9 9 0 0 0-9-9z', 'M7.5 10h.01M9 6.5h.01M14 6h.01M17.5 9h.01'],
  plus: ['M12 5v14M5 12h14'],
  'panel-contract': ['M4 4h16v16H4z', 'M9 4v16', 'M15 9l-3 3 3 3'],
  'panel-expand': ['M4 4h16v16H4z', 'M9 4v16', 'M12 9l3 3-3 3'],
  search: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z', 'M16.5 16.5 21 21'],
  close: ['M6 6l12 12M18 6 6 18'],
  play: ['M8 5v14l11-7z'],
  pause: ['M8 5v14M16 5v14'],
  'chevron-up': ['M6 15l6-6 6 6'],
  'chevron-down': ['M6 9l6 6 6-6'],
  'chevron-right': ['M9 6l6 6-6 6'],
  grid: ['M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z'],
  list: ['M8 6h12M8 12h12M8 18h12', 'M4 6h.01M4 12h.01M4 18h.01'],
  external: ['M14 4h6v6M20 4l-9 9', 'M18 13v6H5V6h6'],
  sliders: ['M4 7h10M18 7h2M4 17h4M12 17h8', 'M16 5v4M10 15v4'],
  sort: ['M8 5v14M5 8l3-3 3 3', 'M16 19V5M13 16l3 3 3-3']
} as const;

export type IconName = keyof typeof PATHS;

export function icon(name: IconName, className = 'ui-icon'): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const isSolid = name === 'dots-vertical';
  svg.setAttribute('fill', isSolid ? 'currentColor' : 'none');
  svg.setAttribute('stroke', isSolid ? 'none' : 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.classList.add(...className.split(/\s+/).filter(Boolean));
  for (const value of PATHS[name] || PATHS.video) {
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', value);
    svg.appendChild(path);
  }
  return svg;
}

export function labeledIcon(name: IconName, text: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  fragment.append(icon(name, 'menu-icon'), document.createTextNode(text));
  return fragment;
}
