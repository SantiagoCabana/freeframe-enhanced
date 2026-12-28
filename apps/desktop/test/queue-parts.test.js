'use strict';

/**
 * Piezas de la cola que suben varios videos a la vez: los cupos compartidos
 * de peticiones y el calculo del tiempo restante de una subida.
 */

const assert = require('assert');

const { createSlots } = require('../dist/main/core/slots');
const { createUploadEta, WINDOW_MS, MIN_SPAN_MS } = require('../dist/main/features/publication/upload-eta');

let checks = 0;
function check(label, condition) {
  assert.ok(condition, label);
  checks += 1;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

(async () => {
  // --- Cupos compartidos ---------------------------------------------------

  const slots = createSlots(2);
  const started = [];
  const gates = [deferred(), deferred(), deferred(), deferred()];
  const runs = gates.map((gate, index) => slots.run(() => {
    started.push(index);
    return gate.promise.then(() => index);
  }));
  await tick();
  check('solo corren tantas tareas como cupos hay', started.length === 2 && slots.active() === 2);
  check('el resto espera en fila', slots.waiting() === 2);

  gates[0].resolve();
  check('la tarea devuelve su resultado', (await runs[0]) === 0);
  await tick();
  check('al liberar un cupo entra la siguiente en orden', started.join(',') === '0,1,2');

  gates[1].reject(new Error('falló'));
  await assert.rejects(runs[1], /falló/);
  await tick();
  check('una tarea que falla tambien suelta su cupo', started.join(',') === '0,1,2,3');

  gates[2].resolve();
  gates[3].resolve();
  await Promise.all([runs[2], runs[3]]);
  check('al terminar no queda nada ocupado', slots.active() === 0 && slots.waiting() === 0);

  // Cancelar mientras espera turno no debe dejar la tarea en la fila.
  const busy = createSlots(1);
  const hold = deferred();
  const first = busy.run(() => hold.promise);
  const controller = new AbortController();
  let ranLate = false;
  const queued = busy.run(() => { ranLate = true; return Promise.resolve(); }, controller.signal);
  await tick();
  controller.abort();
  await assert.rejects(queued, (error) => error.name === 'AbortError');
  check('cancelar en la fila la saca de la espera', busy.waiting() === 0);
  hold.resolve();
  await first;
  await tick();
  check('lo cancelado nunca llega a ejecutarse', ranLate === false && busy.active() === 0);

  const already = new AbortController();
  already.abort();
  await assert.rejects(busy.run(() => Promise.resolve(), already.signal), (error) => error.name === 'AbortError');
  check('una tarea ya cancelada no ocupa cupo', busy.active() === 0);

  // --- Tiempo restante de una subida ----------------------------------------

  const eta = createUploadEta();
  check('con una sola muestra no hay estimacion', eta.sample(0, 1000, 0) === null);
  // 10 bytes por segundo: faltan 600 bytes → 60 s.
  check('estima con la velocidad medida', eta.sample(400, 1000, 40_000) === 60);

  const early = createUploadEta();
  early.sample(0, 1000, 0);
  check('con muy poco tiempo medido no se promete nada', early.sample(100, 1000, MIN_SPAN_MS - 1) === null);

  const stuck = createUploadEta();
  stuck.sample(500, 1000, 0);
  check('sin avance no hay estimacion', stuck.sample(500, 1000, 10_000) === null);

  // La velocidad vieja deja de contar: primero lento, luego rapido.
  const change = createUploadEta();
  change.sample(0, 100_000, 0);
  change.sample(100, 100_000, 10_000); // 10 B/s
  change.sample(200, 100_000, 20_000);
  change.sample(20_200, 100_000, 30_000); // salto a 2000 B/s
  const recent = change.sample(40_200, 100_000, 40_000);
  check('la ventana olvida la velocidad de hace mas de 20 s',
    typeof recent === 'number' && recent < 60 && WINDOW_MS === 20_000);

  change.reset();
  check('tras un corte se vuelve a medir desde cero', change.sample(50_000, 100_000, 50_000) === null);

  const huge = createUploadEta();
  huge.sample(0, Number.MAX_SAFE_INTEGER, 0);
  check('nunca promete mas de una semana', huge.sample(1, Number.MAX_SAFE_INTEGER, 10_000) === 7 * 24 * 3600);
  check('un total invalido no rompe', createUploadEta().sample(1, 0, 0) === null);

  console.log(`queue-parts: PASS (${checks} comprobaciones)`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
