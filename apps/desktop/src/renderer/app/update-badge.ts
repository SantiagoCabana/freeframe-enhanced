/**
 * Insignia de actualizacion junto al logo.
 *
 * El equipo recibe el ejecutable a mano, asi que la aplicacion no puede
 * actualizarse sola: lo unico que hace es avisar y abrir la carpeta compartida.
 * El aviso no se puede cerrar a proposito, para que no se quede nadie con una
 * version vieja por haber descartado el mensaje una vez.
 */

import { byId } from '../core/dom.js';
import type { UpdateStatus } from '../../shared/contracts/updates.js';

export function init(): void {
  const badge = byId<HTMLElement>('update-badge');
  const text = byId<HTMLElement>('update-badge-text');
  const open = byId<HTMLButtonElement>('update-badge-open');

  const paint = (status: UpdateStatus | null): void => {
    const available = status && status.available ? status.available : null;
    badge.hidden = !status || !available;
    if (!status || !available) return;
    text.textContent = `v${available}`;
    badge.setAttribute('aria-label', `Actualización disponible: versión ${available}`);
    badge.title = status.notes
      ? `${status.notes} (tienes la ${status.current})`
      : `Tienes la ${status.current}. Pulsa Actualizar para descargar la ${available}.`;
  };

  open.onclick = async (): Promise<void> => {
    open.disabled = true;
    try {
      // La direccion la decide el proceso principal: aqui no se envia ninguna.
      await window.api.updates.open();
    } catch {
      // Si el navegador no abre, el aviso sigue a la vista para reintentar.
    } finally {
      open.disabled = false;
    }
  };

  window.api.updates.onChanged(paint);
  void window.api.updates.status().then(paint).catch(() => undefined);
}
