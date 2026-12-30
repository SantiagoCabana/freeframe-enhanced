/**
 * Descarga de un video desde el menú de tres puntos.
 *
 * Aquí solo se elige la calidad y se arranca: el progreso y la cancelación
 * viven en la cola de FreeFrame, que ya es donde el usuario vigila su trabajo.
 */

import type { AssetSummary } from '../../../../shared/contracts/index.js';
import { alertDialog, askChoice } from '../../../core/prompt-dialog.js';
import { report, reportError } from './actions.js';

export async function downloadAsset(asset: AssetSummary): Promise<void> {
  report(`Consultando las calidades de "${asset.name}"…`);
  const response = await window.api.freeframe.downloadQualities(asset.id);
  if (!response.ok) {
    // El proceso principal ya dejo el fallo en el registro.
    reportError(response.error || 'No se pudieron consultar las calidades del video.', { log: false });
    return;
  }
  const available = response.data || [];
  report(null);
  const chosen = await askChoice({
    title: 'Descargar',
    message: available.length
      ? `Elige la calidad con la que quieres guardar "${asset.name}".`
      : `"${asset.name}" todavía no tiene calidades listas para descargar.`,
    options: available.length
      ? [{ heading: 'Calidades disponibles' }, ...available.map((quality) => ({ label: quality.label, value: quality.id }))]
      : [],
    emptyMessage: 'Vuelve a intentarlo cuando termine de procesarse.'
  });
  if (typeof chosen !== 'string') return;
  const started = await window.api.freeframe.downloadStart(asset.id, chosen, asset.name);
  // El nombre repetido es el fallo habitual: se avisa en un modal porque el
  // usuario acaba de elegir la ruta y necesita saber que nada se encoló.
  if (!started.ok) {
    await alertDialog({
      title: 'No se pudo añadir a la cola',
      message: started.error || 'No se pudo iniciar la descarga.',
      confirmLabel: 'Entendido'
    });
  }
}
