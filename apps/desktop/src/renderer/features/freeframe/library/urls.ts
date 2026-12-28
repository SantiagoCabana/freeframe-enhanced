/**
 * Direcciones publicas de FreeFrame.
 *
 * La direccion de la web depende del servidor que el usuario configuro: la
 * informa el propio servidor y llega con el estado de la cuenta. Mientras no
 * se conozca, no se ofrece abrir nada en el navegador.
 */

import type { AssetSummary } from '../../../../shared/contracts/index.js';
import { projectId } from './state.js';

let webBaseUrl: string | null = null;

export function setWebBaseUrl(url: string | null | undefined): void {
  const value = typeof url === 'string' ? url.trim().replace(/\/+$/, '') : '';
  webBaseUrl = /^https?:\/\//i.test(value) ? value : null;
}

/**
 * URL publica de un video en la web de FreeFrame.
 *
 * La forma corta `/assets/{id}` NO resuelve: el asset cuelga del proyecto y
 * sin el prefijo la web abre una pagina rota. Como el detalle se puede abrir
 * desde varios lados, el id del proyecto se toma del propio asset cuando el
 * backend lo manda y solo se cae al proyecto en el que estamos parados.
 */
export function assetWebUrl(asset: AssetSummary | null | undefined): string | null {
  const owner = (asset && (asset.project_id || asset.projectId)) || projectId;
  if (!webBaseUrl || !owner || !asset || !asset.id) return null;
  return `${webBaseUrl}/projects/${owner}/assets/${asset.id}`;
}

export function shareWebUrl(token: string | null | undefined): string | null {
  return webBaseUrl && token ? `${webBaseUrl}/share/${token}` : null;
}
