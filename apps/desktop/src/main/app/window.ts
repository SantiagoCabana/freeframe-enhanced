'use strict';

/**
 * Calculo del tamano inicial de la ventana.
 *
 * Se separa del resto para poder probarlo sin abrir ventanas reales y sin
 * depender del monitor de quien corre los tests.
 */

/** Tamano deseado en un monitor comodo. */
const DEFAULT_WIDTH = 1200;
const DEFAULT_HEIGHT = 800;

/**
 * Piso absoluto. Por debajo de esto la grilla de la biblioteca se rompe.
 * 900x600 entra en cualquier pantalla que soporte Windows 10 en adelante.
 */
const MIN_WIDTH = 900;
const MIN_HEIGHT = 600;

/**
 * Margen que dejamos libre para que la ventana no quede pegada a los bordes ni
 * tapada por la barra de tareas cuando la pantalla es justa. En laptops de
 * 1366x768 el area util suele ser 1366x728, asi que sin este margen la ventana
 * quedaria al ras.
 */
const SCREEN_MARGIN = 40;

/**
 * Ajusta el tamano deseado al area de trabajo disponible.
 *
 * `workArea` ya excluye la barra de tareas de Windows y el panel de GNOME, asi
 * que es la referencia correcta (no usar el tamano fisico de la pantalla).
 *
 * Los minimos se respetan aunque la pantalla sea mas chica: preferimos que el
 * usuario pueda mover la ventana a que el layout se rompa.
 *
 * @param {{ width: number, height: number }} workArea
 * @returns {{ width: number, height: number, minWidth: number, minHeight: number }}
 */
interface WorkArea {
  width: number;
  height: number;
}

interface WindowSize extends WorkArea {
  minWidth: number;
  minHeight: number;
}

function computeWindowSize(workArea: Partial<WorkArea> | null | undefined): WindowSize {
  // Si no hay datos de pantalla usables, usamos el tamano deseado tal cual:
  // restarle el margen no tendria sentido porque no sabemos contra que area
  // estariamos protegiendo.
  const availableWidth = workArea?.width;
  const availableHeight = workArea?.height;
  const hasWidth = typeof availableWidth === 'number' && Number.isFinite(availableWidth) && availableWidth > 0;
  const hasHeight = typeof availableHeight === 'number' && Number.isFinite(availableHeight) && availableHeight > 0;

  const width = hasWidth
    ? clamp(availableWidth - SCREEN_MARGIN, MIN_WIDTH, DEFAULT_WIDTH)
    : DEFAULT_WIDTH;
  const height = hasHeight
    ? clamp(availableHeight - SCREEN_MARGIN, MIN_HEIGHT, DEFAULT_HEIGHT)
    : DEFAULT_HEIGHT;

  return {
    width,
    height,
    // Si la pantalla no da para el minimo, bajamos el minimo tambien; de lo
    // contrario Electron impide achicar la ventana y parte queda inalcanzable.
    minWidth: Math.min(MIN_WIDTH, width),
    minHeight: Math.min(MIN_HEIGHT, height)
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

module.exports = {
  computeWindowSize,
  DEFAULT_WIDTH,
  DEFAULT_HEIGHT,
  MIN_WIDTH,
  MIN_HEIGHT,
  SCREEN_MARGIN
};
