'use strict';

const { powerSaveBlocker } = require('electron');
const { holdSystemAwake, releaseSystemAwake } = require('./windows-qos');

/**
 * Evita que el sistema se suspenda mientras hay trabajo real en curso.
 *
 * Una conversion larga o una subida de varios gigas pueden durar mas que el
 * tiempo de inactividad configurado en Windows. Si la ventana esta minimizada
 * nada cuenta como actividad del usuario, asi que el equipo se dormia a mitad
 * del trabajo y al despertar parecia que la cola se habia "pausado".
 *
 * Se usa `prevent-app-suspension` y no `prevent-display-sleep` a proposito:
 * apagar la pantalla esta bien, suspender el proceso no.
 *
 * En Windows ese bloqueo se traduce a "necesito ejecutarme", que en los
 * equipos antiguos arrastraba consigo "no te duermas", pero en los portatiles
 * modernos (Modern Standby) ya no: el equipo se dormia igual a mitad de una
 * conversion. Por eso, ademas, se pide explicitamente que el sistema siga
 * activo mientras quede trabajo.
 *
 * El control es por clave y con recuento: cada conversion y cada subida
 * retiene la suya y la suelta al terminar. El bloqueo real solo se levanta
 * cuando no queda ninguna, para que una cola de varios videos no lo encienda
 * y lo apague entre archivo y archivo.
 */

const held = new Set<string>();
let blockerId: number | null = null;
let awakeHandle: { kill: () => void } | null = null;

function refresh(): void {
  if (held.size > 0 && blockerId === null) {
    try {
      blockerId = powerSaveBlocker.start('prevent-app-suspension');
    } catch {
      // Sin bloqueo el trabajo sigue igual: solo se pierde la garantia de que
      // el sistema no se duerma. Nunca vale sacrificar la conversion por esto.
      blockerId = null;
    }
    if (awakeHandle === null) awakeHandle = holdSystemAwake();
    return;
  }

  if (held.size === 0 && blockerId !== null) {
    try {
      if (powerSaveBlocker.isStarted(blockerId)) powerSaveBlocker.stop(blockerId);
    } catch {
      // Igual que arriba: liberar es mejor esfuerzo.
    }
    blockerId = null;
  }

  if (held.size === 0 && awakeHandle !== null) {
    releaseSystemAwake(awakeHandle);
    awakeHandle = null;
  }
}

/** Retiene el bloqueo para `key`. Repetir la misma clave no acumula. */
function retain(key: string): void {
  if (!key || held.has(key)) return;
  held.add(key);
  refresh();
}

/** Suelta el bloqueo de `key`. Soltar algo que no se retuvo no hace nada. */
function release(key: string): void {
  if (!key || !held.delete(key)) return;
  refresh();
}

/** Suelta todo. Se usa al cerrar la aplicacion. */
function releaseAll(): void {
  if (held.size === 0) return;
  held.clear();
  refresh();
}

/** True si el bloqueo del sistema esta activo ahora mismo. */
function isBlocking(): boolean {
  return blockerId !== null;
}

/** Claves retenidas, para diagnostico y pruebas. */
function heldKeys(): string[] {
  return [...held];
}

module.exports = { retain, release, releaseAll, isBlocking, heldKeys };
