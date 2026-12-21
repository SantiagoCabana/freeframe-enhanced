/**
 * Direcciones publicas de FreeFrame.
 */

import type { AssetSummary } from '../../../../shared/contracts/index.js';
import { projectId } from './state.js';

const WEB_BASE_URL = 'https://freeframe.example.test';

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
  if (!owner || !asset || !asset.id) return null;
  return `${WEB_BASE_URL}/projects/${owner}/assets/${asset.id}`;
}

export function shareWebUrl(token: string | null | undefined): string | null {
  return token ? `${WEB_BASE_URL}/share/${token}` : null;
}
