'use strict';

/**
 * El lote de conversion y el bloqueo de suspension.
 *
 * Son las dos piezas que hacen que dejar varios videos convirtiendo y minimizar
 * la ventana funcione: el bucle vive en el proceso principal y el sistema no se
 * duerme a mitad. Se prueban con dobles porque convertir de verdad necesitaria
 * FFmpeg y archivos reales.
 */

const assert = require('assert');
const Module = require('module');

let checks = 0;
function check(label, condition) {
  assert.ok(condition, label);
  checks += 1;
}

// --- Dobles del entorno ---------------------------------------------------

// Lo que cada ventana falsa recibio por 'video:batch'.
const sent = [];
const windows = [
  { destroyed: false, isDestroyed() { return this.destroyed; }, webContents: { send: (channel, payload) => sent.push({ window: 'a', channel, payload }) } },
  { destroyed: true, isDestroyed() { return this.destroyed; }, webContents: { send: (channel, payload) => sent.push({ window: 'destruida', channel, payload }) } }
];

const blocker = { started: [], stopped: [], nextId: 1, active: new Set() };
const electronDouble = {
  app: { getPath: () => '/tmp' },
  BrowserWindow: { getAllWindows: () => windows },
  powerSaveBlocker: {
    start(reason) {
      const id = blocker.nextId++;
      blocker.started.push({ id, reason });
      blocker.active.add(id);
      return id;
    },
    isStarted: (id) => blocker.active.has(id),
    stop(id) {
      blocker.stopped.push(id);
      blocker.active.delete(id);
    }
  }
};

// El servicio real arrancaria FFmpeg: se sustituye por una conversion falsa que
// podemos resolver cuando queramos, para observar el lote a mitad de camino.
const conversions = [];
const convertServiceDouble = {
  convertFile: (file) => new Promise((resolve, reject) => {
    // `settled` deja ver cuales siguen esperando respuesta, para poder cerrar
    // un lote a medias sin abandonar promesas que el bucle real aun espera.
    const entry = { file, settled: false };
    entry.resolve = (value) => { entry.settled = true; resolve(value); };
    entry.reject = (error) => { entry.settled = true; reject(error); };
    conversions.push(entry);
  })
};

// La peticion de "no suspendas el equipo" es nativa de Windows: se sustituye
// para poder comprobar que se pide y se retira en cualquier sistema.
const awake = { held: 0, released: 0 };
const windowsQosDouble = {
  holdSystemAwake() {
    awake.held += 1;
    return { kill() { awake.released += 1; } };
  },
  releaseSystemAwake(handle) {
    if (handle) handle.kill();
  },
  requestHighQos: () => false,
  requestHighQosForSelf: () => false
};

// El perfil decide cuántos archivos van a la vez. Las pruebas de orden usan
// uno (Turbo 1 a la vez / Equilibrado); al final se prueba con tres.
const profile = { limit: 1 };
const resourceProfileDouble = { concurrencyLimit: () => profile.limit };

const servicePath = require.resolve('../dist/main/features/convert/convert.service');
const originalLoad = Module._load;
Module._load = function patched(request, parent, isMain) {
  if (request === 'electron') return electronDouble;
  if (request === './convert.service') return convertServiceDouble;
  if (request === './windows-qos') return windowsQosDouble;
  if (request === './encoding/resource-profile') return resourceProfileDouble;
  return originalLoad.call(this, request, parent, isMain);
};
require.cache[servicePath] = { id: servicePath, filename: servicePath, loaded: true, exports: convertServiceDouble };

const batch = require('../dist/main/features/convert/convert-batch');
const powerGuard = require('../dist/main/core/power-guard');
Module._load = originalLoad;

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Arranca un lote limpio sin arrastrar conversiones ni avisos del anterior. */
async function freshBatch(files) {
  batch.reset();
  sent.length = 0;
  conversions.length = 0;
  const initial = batch.start(files);
  await tick();
  return initial;
}

/**
 * Deja terminar el lote resolviendo lo que quede pendiente.
 *
 * Nunca se vacia `conversions` a mano: el bucle real sigue esperando esas
 * promesas y abandonarlas dejaba la prueba colgada sin decir por que.
 */
async function drain() {
  for (let guard = 0; guard < 50 && batch.isRunning(); guard += 1) {
    const next = conversions.find((item) => !item.settled);
    if (next) {
      next.settled = true;
      next.resolve({ success: true, outputDir: '/out' });
    }
    await tick();
    await tick();
  }
  await batch.loopPromise();
}
const eventsOf = (phase) => sent.filter((item) => item.payload.phase === phase);
const lastState = () => sent[sent.length - 1].payload.state;

// --- El lote avanza solo, sin la ventana ---------------------------------

(async () => {
  const initial = batch.start(['/a.mp4', '/b.mp4', '/c.mp4']);
  check('arrancar devuelve enseguida sin esperar a que termine', initial.running === true);
  check('el estado inicial cuenta los tres archivos', initial.total === 3 && initial.completed === 0);
  // El bucle corre hasta su primer `await`, asi que al devolver el control ya
  // tomo el primer archivo. Eso es lo que se quiere: no espera a nadie.
  check('el primero ya esta en marcha al volver', initial.files[0].status === 'converting');
  check('los demas esperan su turno', initial.files.slice(1).every((item) => item.status === 'pending'));

  const repeated = batch.start(['/z.mp4']);
  check('pedir otro lote mientras uno corre no lo reemplaza', repeated.total === 3);

  await tick();
  check('avisa del arranque', eventsOf('start').length === 1);
  check('el aviso solo va a las ventanas vivas', sent.every((item) => item.window === 'a'));
  check('el canal es el del contrato', sent.every((item) => item.channel === 'video:batch'));

  check('convierte un archivo a la vez', conversions.length === 1);
  check('empieza por el primero', conversions[0].file === '/a.mp4');
  check('informa cual empezo', eventsOf('file-start').length === 1 && lastState().current === '/a.mp4');

  // Primer archivo correcto.
  conversions[0].resolve({ success: true, outputDir: '/out/a', usedCopy: false, backendLabel: 'CPU' });
  await tick();
  await tick();
  check('pasa al siguiente sin que nadie lo pida', conversions.length === 2 && conversions[1].file === '/b.mp4');
  check('el primero queda como terminado', lastState().files[0].status === 'done');
  check('el avance se refleja en el contador', lastState().completed === 1);
  check('el resultado viaja en el aviso', eventsOf('file-done')[0].payload.result.success === true);

  // Segundo archivo con error: el lote no debe detenerse.
  conversions[1].resolve({ success: false, error: 'formato no soportado' });
  await tick();
  await tick();
  check('un archivo con error no corta el lote', conversions.length === 3 && conversions[2].file === '/c.mp4');
  check('el fallido queda marcado como error', lastState().files[1].status === 'error');

  // Tercer archivo: la promesa rechaza, que es distinto de resolver con error.
  conversions[2].reject(new Error('se cayo el proceso'));
  await batch.loopPromise();
  await tick();
  check('una excepcion se convierte en resultado de error', lastState().files[2].status === 'error');
  check('el mensaje de la excepcion se conserva', lastState().files[2].result.error === 'se cayo el proceso');
  check('al acabar avisa del cierre', eventsOf('done').length === 1);
  check('ya no queda nada corriendo', batch.isRunning() === false && lastState().running === false);
  check('los tres cuentan como completados', lastState().completed === 3);

  // --- Cancelar ----------------------------------------------------------

  await freshBatch(['/uno.mp4', '/dos.mp4', '/tres.mp4']);

  const skipped = batch.cancelFile('/tres.mp4');
  check('se puede cancelar un archivo que aun espera', skipped === true);
  const active = batch.cancelFile('/uno.mp4');
  check('el archivo en curso no se cancela aca: lo mata FFmpeg', active === false);
  check('cancelar algo ajeno al lote no hace nada', batch.cancelFile('/otro.mp4') === false);

  conversions[0].resolve({ success: false, error: 'cancelado', cancelled: true });
  await tick();
  await tick();
  check('un archivo cancelado se distingue de uno con error', lastState().files[0].status === 'cancelled');
  check('el lote sigue con el siguiente pendiente', conversions.length === 2 && conversions[1].file === '/dos.mp4');

  conversions[1].resolve({ success: true, outputDir: '/out/dos' });
  await batch.loopPromise();
  await tick();
  check('el cancelado de antemano nunca se convirtio', conversions.length === 2);
  check('y queda registrado como cancelado', lastState().files[2].status === 'cancelled');

  // Cancelar todo a mitad.
  await freshBatch(['/x.mp4', '/y.mp4', '/z.mp4']);
  const pending = batch.cancelAll();
  check('cancelar todo informa cuantos esperaban', pending === 2);
  conversions[0].resolve({ success: false, error: 'cancelado', cancelled: true });
  await batch.loopPromise();
  await tick();
  check('tras cancelar todo no se convierte nada mas', conversions.length === 1);
  check('ninguno queda pendiente', lastState().files.every((item) => item.status === 'cancelled'));
  check('cancelar todo sin lote no falla', (batch.reset(), batch.cancelAll()) === 0);

  // --- El estado sobrevive a una recarga de la ventana -------------------

  await freshBatch(['/vivo.mp4', '/espera.mp4']);
  const snapshot = batch.state();
  check('el estado se puede consultar en cualquier momento', snapshot.running === true && snapshot.total === 2);
  check('e indica en que archivo va', snapshot.current === '/vivo.mp4');
  check('y cual sigue pendiente', snapshot.files[1].status === 'pending');
  await drain();

  // --- Rutas descartadas -------------------------------------------------

  check('una lista vacia no arranca nada', batch.start([]).running === false);
  check('algo que no es lista no arranca nada', batch.start(null).running === false);
  const dirty = await freshBatch(['/a.mp4', '/a.mp4', '', '/b.mp4']);
  check('se descartan repetidos y vacios', dirty.total === 2);
  await drain();

  // --- Turbo (3 a la vez): cada archivo empieza apenas hay lugar ----------

  profile.limit = 3;
  const parallel = await freshBatch(['/p1.mp4', '/p2.mp4', '/p3.mp4', '/p4.mp4']);
  check('con Turbo (3 a la vez) arrancan tres de inmediato',
    conversions.length === 3 && parallel.files.slice(0, 3).every((item) => item.status === 'converting'));
  check('el cuarto espera su lugar', parallel.files[3].status === 'pending');
  conversions[1].resolve({ success: true, outputDir: '/out' });
  await tick();
  await tick();
  check('al terminar uno, el cuarto empieza sin esperar a los otros',
    conversions.length === 4 && conversions[3].file === '/p4.mp4' && !conversions[0].settled);
  check('nunca hay más de tres a la vez',
    lastState().files.filter((item) => item.status === 'converting').length === 3);
  check('el estado señala el primero en curso', lastState().current === '/p1.mp4');
  await drain();
  check('el lote en paralelo termina completo', batch.state().completed === 4 && !batch.isRunning());
  profile.limit = 1;

  // --- El sistema no se duerme mientras hay trabajo ---------------------

  check('sin trabajo no hay bloqueo', powerGuard.isBlocking() === false);
  powerGuard.retain('convert:/a.mp4');
  check('la primera retencion levanta el bloqueo', powerGuard.isBlocking() === true);
  check('se pide evitar la suspension, no apagar la pantalla',
    blocker.started.length === 1 && blocker.started[0].reason === 'prevent-app-suspension');
  // En Modern Standby "necesito ejecutarme" no basta: hay que pedir aparte que
  // el sistema siga activo o el portatil se duerme a mitad de la conversion.
  check('ademas se pide que el equipo no entre en reposo', awake.held === 1);

  powerGuard.retain('upload:v1');
  check('una segunda retencion no abre otro bloqueo', blocker.started.length === 1);
  check('ni una segunda peticion de equipo activo', awake.held === 1);
  check('ambas claves quedan registradas', powerGuard.heldKeys().length === 2);
  powerGuard.retain('upload:v1');
  check('repetir la misma clave no acumula', powerGuard.heldKeys().length === 2);

  powerGuard.release('convert:/a.mp4');
  check('con trabajo restante el bloqueo sigue en pie', powerGuard.isBlocking() === true && blocker.stopped.length === 0);
  powerGuard.release('upload:v1');
  check('al soltar la ultima se libera el sistema', powerGuard.isBlocking() === false && blocker.stopped.length === 1);
  check('y se retira la peticion de equipo activo', awake.released === 1);
  powerGuard.release('inexistente');
  check('soltar algo no retenido no vuelve a liberar', blocker.stopped.length === 1);

  powerGuard.retain('convert:/b.mp4');
  powerGuard.retain('upload:v2');
  check('vuelve a bloquear cuando aparece trabajo nuevo', powerGuard.isBlocking() === true && blocker.started.length === 2);
  check('y vuelve a pedir que el equipo no duerma', awake.held === 2);
  powerGuard.releaseAll();
  check('cerrar la aplicacion lo suelta todo', powerGuard.isBlocking() === false && powerGuard.heldKeys().length === 0);
  check('y detiene el bloqueo del sistema', blocker.stopped.length === 2 && awake.released === 2);
  powerGuard.releaseAll();
  check('soltar todo dos veces no falla', blocker.stopped.length === 2);

  console.log(`convert-batch: PASS (${checks} comprobaciones)`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
