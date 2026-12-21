'use strict';

import * as router from './router.js';
import * as convertView from '../features/convert/convert.view.js';
import * as uploadsView from '../features/freeframe/uploads.view.js';
import * as logs from '../core/activity-log.js';
import * as shell from './shell.js';
import * as activityPanel from '../features/activity/activity-panel.js';
import * as globalSearch from './global-search.js';
import * as theme from './theme.js';
import * as uiGuard from '../core/ui-guard.js';
import * as updateBadge from './update-badge.js';

/**
 * Punto de entrada de la UI: registra las vistas y arranca en Biblioteca.
 *
 * Las vistas se cargan una sola vez y quedan vivas; el router solo las
 * muestra u oculta. Ver router.js para el motivo.
 */

// Primero de todo: cualquier fallo posterior tiene que encontrar la red puesta.
// Sin esto, una excepcion sin capturar dejaba la ventana en blanco sin aviso.
uiGuard.init();

void theme.init();

router.register('convert', convertView as unknown as { onShow?: () => void });
router.register('remote', uploadsView);

convertView.init({
  // Al terminar una tanda, las Subidas quedaron viejas. Se refrescan solo si
  // estan a la vista; si no, se actualizaran al volver a abrirlas.
  onConverted: (): void => {
    if (router.getActiveTab() === 'remote') uploadsView.load();
  }
});

router.init('remote');

const HEARTBEAT_MS = 5_000;
let heartbeatExpectedAt = performance.now() + HEARTBEAT_MS;
window.setInterval(() => {
  const now = performance.now();
  // El latido es diagnostico: si falla no debe tumbar nada ni inundar el log.
  // Con un preload viejo `diagnostics` podria no existir.
  try {
    window.api.diagnostics?.heartbeat({
      eventLoopLagMs: Math.max(0, now - heartbeatExpectedAt)
    });
  } catch {
    // Sin latido se pierde una metrica, no la aplicacion.
  }
  heartbeatExpectedAt = now + HEARTBEAT_MS;
}, HEARTBEAT_MS);

logs.init();
shell.init();
activityPanel.init();
globalSearch.init();
updateBadge.init();
