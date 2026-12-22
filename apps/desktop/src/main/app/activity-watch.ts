'use strict';

const { powerMonitor } = require('electron');
const activityLog = require('../core/activity-log');
const powerGuard = require('../core/power-guard');
import type { BrowserWindow } from 'electron';

/**
 * Deja constancia de lo que el sistema hace por su cuenta mientras hay trabajo.
 *
 * Varios usuarios describieron lo mismo: con la ventana minimizada o fuera de
 * la vista, convertir y subir se volvia lentisimo y a veces parecia detenerse.
 * Las causas probables son del sistema operativo, no de la aplicacion, y
 * ninguna dejaba rastro en el historial: al revisar el registro no habia forma
 * de distinguir "Windows nos relego" de "el equipo se durmio" o de un fallo
 * real de la conversion.
 *
 * Esto anota minimizar, restaurar, ocultar, suspender, despertar y los cambios
 * de bateria, pero SOLO cuando hay una conversion o una subida en curso: fuera
 * de eso no aporta nada y solo ensuciaria el historial. Con esa pista, un
 * reporte de "se quedo parado" se puede leer contra lo que hizo el equipo.
 */

let registered = false;

/** True si hay conversion o subida en curso (el guardian de energia lo sabe). */
function working(): boolean {
  return powerGuard.isBlocking();
}

function note(message: string, detail: string | null = null): void {
  if (!working()) return;
  activityLog.write('info', 'Sistema', message, detail, { trabajos: powerGuard.heldKeys() });
}

/**
 * Empieza a observar. Repetir la llamada no duplica los avisos.
 *
 * @param getWindow Devuelve la ventana principal, o null si aun no existe.
 */
function register(getWindow: () => BrowserWindow | null): void {
  if (registered) return;
  registered = true;

  const window = typeof getWindow === 'function' ? getWindow() : null;
  if (window) {
    window.on('minimize', () => {
      note(
        'La ventana se minimizó durante un trabajo en curso.',
        'Windows puede reducir la velocidad del procesador cuando no ve la aplicación.'
      );
    });
    window.on('restore', () => note('La ventana volvió a la vista.'));
    window.on('hide', () => note('La ventana se ocultó durante un trabajo en curso.'));
    window.on('show', () => note('La ventana volvió a mostrarse.'));
  }

  try {
    powerMonitor.on('suspend', () => {
      // Este si se registra siempre: si el equipo se suspende con trabajo
      // pendiente, es la explicacion directa de una cola "detenida".
      if (working()) {
        activityLog.write(
          'warning',
          'Sistema',
          'El equipo se suspendió con un trabajo en curso.',
          'Al reanudar, la conversión o la subida continúan desde donde quedaron.',
          { trabajos: powerGuard.heldKeys() }
        );
      }
    });
    powerMonitor.on('resume', () => note('El equipo despertó de la suspensión.'));
    powerMonitor.on('on-battery', () => {
      note(
        'El equipo pasó a batería durante un trabajo en curso.',
        'Con batería, Windows suele limitar la velocidad del procesador.'
      );
    });
    powerMonitor.on('on-ac', () => note('El equipo volvió a la corriente.'));
  } catch {
    // powerMonitor no esta disponible en algunos entornos de prueba: sin
    // observacion la aplicacion funciona igual.
  }
}

module.exports = { register, working };
