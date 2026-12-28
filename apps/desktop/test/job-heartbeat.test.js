'use strict';

/**
 * Lo que este equipo le cuenta a FreeFrame sobre su cola.
 *
 * Al publicar desde la aplicacion, convertir y subir ocurre en la maquina del
 * usuario y puede durar horas. Sin este informe el resto del proyecto no ve
 * nada: no distingue un video en camino de uno que nadie empezo, y una subida
 * cortada por un reinicio parece seguir en marcha.
 *
 * Lo que se comprueba aqui es que el informe diga la verdad sobre lo que esta
 * pasando y que no estorbe cuando falla: la conversion y la subida son el
 * trabajo real, el informe solo es lo que otros ven.
 */

const assert = require('assert');
const Module = require('module');

let checks = 0;
function check(label, condition) {
  assert.ok(condition, label);
  checks += 1;
}

// --- Doble del servicio de FreeFrame -------------------------------------

const sent = [];
let loggedIn = true;
let failNext = null;
const freeframeDouble = {
  hasSession: () => loggedIn,
  async reportJobs(jobs) {
    if (failNext) {
      const error = new Error(failNext);
      failNext = null;
      throw error;
    }
    sent.push(jobs);
    return jobs;
  }
};

const originalLoad = Module._load;
Module._load = function patched(request, parent, isMain) {
  if (request === 'electron') return { app: { getPath: () => '/tmp' } };
  if (request === '../freeframe/freeframe.service') return freeframeDouble;
  return originalLoad.call(this, request, parent, isMain);
};

const heartbeat = require('../dist/main/features/publication/job-heartbeat');

function job(overrides) {
  return {
    id: 'job-1',
    label: 'Clase 1.mp4',
    phase: 'converting',
    percent: 40,
    etaSec: 120,
    error: null,
    versionId: null,
    options: { projectId: 'p-1' },
    ...overrides
  };
}

(async () => {
  // --- El informe describe la cola tal y como esta --------------------------

  const report = heartbeat.buildReport([
    job({ id: 'a', phase: 'uploading', percent: 80, versionId: 'v-9', options: { projectId: 'p-1', folderId: 'f-3', assetId: 'a-9' } }),
    job({ id: 'b', phase: 'error', error: 'No hay espacio en disco.' })
  ]);
  check('cada trabajo viaja con su identificador local', report.map((r) => r.client_job_id).join(',') === 'a,b');
  check('la fase de subida se informa tal cual', report[0].phase === 'uploading');
  check('la carpeta de destino viaja para que la web diga dónde se sube; sin ella es la raíz',
    report[0].folder_id === 'f-3' && report[1].folder_id === null);
  check('el video reservado viaja para poder enlazarlo', report[0].asset_id === 'a-9' && report[0].version_id === 'v-9');
  check('un fallo se informa como tal, con su motivo',
    report[1].phase === 'failed' && report[1].error === 'No hay espacio en disco.');

  // En cola y en pausa son lo mismo visto desde fuera: el archivo espera y no
  // le esta pasando nada. Mostrar "pausado" solo invitaria a preguntar por que.
  const waiting = heartbeat.buildReport([job({ id: 'c', phase: 'queued' }), job({ id: 'd', phase: 'paused' })]);
  check('en cola y en pausa se informan igual: esperando',
    waiting.every((entry) => entry.phase === 'waiting'));

  // --- Lo que no se puede informar se queda fuera ---------------------------

  const noProject = heartbeat.buildReport([job({ options: {} }), job({ id: 'e', options: null })]);
  check('sin proyecto no hay informe: nadie sabria quien puede verlo', noProject.length === 0);

  const absurd = heartbeat.buildReport([
    job({ id: 'f', percent: 140, etaSec: -3 }),
    job({ id: 'g', percent: null, etaSec: null })
  ]);
  check('un porcentaje imposible se recorta antes de salir', absurd[0].percent === 100);
  check('una estimacion negativa se descarta', absurd[0].eta_sec === null);
  check('sin datos de avance se informa sin ellos', absurd[1].percent === null && absurd[1].eta_sec === null);

  const long = heartbeat.buildReport([job({ label: 'x'.repeat(400), error: 'y'.repeat(900) })]);
  check('un nombre larguisimo no hace fallar el informe entero', long[0].label.length === 255);
  check('un error larguisimo se recorta, no se descarta', long[0].error.length === 500);

  const flood = heartbeat.buildReport(Array.from({ length: 250 }, (_, i) => job({ id: `j-${i}` })));
  check('una cola enorme se limita a lo que el servidor acepta', flood.length === 200);

  // --- Latir o callarse ------------------------------------------------------

  check('con trabajo en marcha hay algo que contar', heartbeat.hasWork([job({ phase: 'uploading' })]) === true);
  check('una cola terminada ya no necesita latidos',
    heartbeat.hasWork([job({ phase: 'done' }), job({ phase: 'cancelled' }), job({ phase: 'error' })]) === false);

  // --- El latido en funcionamiento -------------------------------------------

  let queue = [job({ phase: 'uploading' })];
  heartbeat.start(() => queue);
  await new Promise((resolve) => setImmediate(resolve));
  check('al arrancar se informa de inmediato, sin esperar al ciclo', sent.length === 1);
  check('lo enviado es la cola completa, no un cambio suelto', sent[0].length === 1);

  // Con trabajo activo se repite aunque nada cambie: ese silencio es justo lo
  // que el panel interpreta como "interrumpido".
  heartbeat.nudge();
  await new Promise((resolve) => setImmediate(resolve));
  check('con trabajo activo se sigue informando aunque no cambie nada', sent.length === 2);

  queue = [job({ phase: 'done' })];
  heartbeat.nudge();
  await new Promise((resolve) => setImmediate(resolve));
  check('el final se informa una vez para cerrar la fila', sent.length === 3);
  heartbeat.nudge();
  await new Promise((resolve) => setImmediate(resolve));
  check('con la cola quieta y terminada no se repite el informe', sent.length === 3);

  // --- Fallar informando no puede frenar el trabajo ---------------------------

  const before = sent.length;
  failNext = 'La red no responde';
  queue = [job({ phase: 'uploading' })];
  heartbeat.nudge();
  await new Promise((resolve) => setImmediate(resolve));
  check('un informe perdido no interrumpe nada', sent.length === before);
  heartbeat.nudge();
  await new Promise((resolve) => setImmediate(resolve));
  check('el siguiente latido lo reintenta', sent.length === before + 1);

  loggedIn = false;
  const offline = sent.length;
  heartbeat.nudge();
  await new Promise((resolve) => setImmediate(resolve));
  check('sin sesion no se llama a la API: no hay a quien informar', sent.length === offline);
  loggedIn = true;

  // Un cambio que llega mientras otro informe viaja no se pierde: se manda en
  // cuanto termina el envío en curso, sin esperar al siguiente ciclo.
  let releaseSlow;
  const slowSent = sent.length;
  freeframeDouble.reportJobs = async (jobs) => {
    await new Promise((resolve) => { releaseSlow = resolve; });
    sent.push(jobs);
    return jobs;
  };
  queue = [job({ phase: 'uploading', percent: 10 })];
  heartbeat.nudge();
  await new Promise((resolve) => setImmediate(resolve));
  queue = [job({ phase: 'cancelled' })];
  heartbeat.nudge();
  freeframeDouble.reportJobs = async (jobs) => { sent.push(jobs); return jobs; };
  releaseSlow();
  await new Promise((resolve) => setTimeout(resolve, 10));
  check('un cambio durante un envío se manda al terminar',
    sent.length === slowSent + 2 && sent.at(-1)[0].phase === 'cancelled');

  heartbeat.stop();
  const stoppedAt = sent.length;
  heartbeat.nudge();
  await new Promise((resolve) => setImmediate(resolve));
  check('al cerrar deja de informar', sent.length === stoppedAt);

  console.log(`job-heartbeat: PASS (${checks} comprobaciones)`);
})().catch((error) => {
  console.error('job-heartbeat: FAIL');
  console.error(error);
  process.exit(1);
});
