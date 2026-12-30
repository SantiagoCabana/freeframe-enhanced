'use strict';

const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const originalLoad = Module._load;
Module._load = function patched(request, parent, isMain) {
  if (request === 'electron') return { app: { getPath: () => '/tmp' } };
  return originalLoad.call(this, request, parent, isMain);
};

const ladder = require('../dist/main/features/convert/encoding/ladder');
const hls = require('../dist/main/features/convert/encoding/hls');
const progress = require('../dist/main/features/convert/encoding/progress');
const resources = require('../dist/main/features/convert/encoding/resource-profile');
const hardware = require('../dist/main/features/convert/encoding/hardware');
const runner = require('../dist/main/core/ffmpeg/runner');
const jobs = require('../dist/main/core/conversion-jobs');
const gate = require('../dist/main/features/convert/conversion-gate');
const storage = require('../dist/main/core/fs/storage');
const fileHash = require('../dist/main/core/fs/file-hash');
Module._load = originalLoad;

const landscape = ladder.buildLadder({ width: 1920, height: 1080, videoKbps: 5000 });
assert(landscape.length > 1, 'genera varias calidades para 1080p');
assert.deepStrictEqual([landscape[0].width, landscape[0].height], [1920, 1080]);
assert(landscape.every((rung) => rung.width % 2 === 0 && rung.height % 2 === 0));
assert(landscape.every((rung) => rung.width <= 1920 && rung.height <= 1080), 'nunca escala hacia arriba');

const portrait = ladder.buildLadder({ width: 1080, height: 1920, videoKbps: 5000 });
assert.deepStrictEqual([portrait[0].width, portrait[0].height], [1080, 1920]);
assert(portrait.slice(1).every((rung) => rung.height > rung.width), 'conserva orientación vertical');

const tiny = ladder.buildLadder({ width: 321, height: 241, videoKbps: 300 });
assert.strictEqual(tiny.length, 1);
assert.strictEqual(tiny[0].width % 2, 0);
assert.strictEqual(tiny[0].height % 2, 0);

const copyable = {
  ok: true, durationSec: 60, width: 1920, height: 1080, fps: 30,
  videoCodec: 'h264', audioCodec: 'aac', videoKbps: 5000, gopSeconds: 6
};
assert.strictEqual(hls.canCopyTopRung(copyable), true);
assert.strictEqual(hls.canCopyTopRung({ ...copyable, gopSeconds: 8 }), false);
assert.strictEqual(hls.canCopyTopRung({ ...copyable, videoCodec: 'vp9' }), false);

const output = hls.buildHlsArgs({
  inputFile: '/tmp/source.mp4', outputDir: '/tmp/out', info: copyable, ladder: landscape,
  backend: null
});
assert.strictEqual(output.useCopy, true);
assert(output.args.includes('-var_stream_map'));
assert(output.args.includes('copy'));
assert(output.args.some((arg) => arg.includes('name:1080p')));
assert.strictEqual(output.accelerated, false, 'sin backend se convierte por procesador');
assert.strictEqual(output.hardwareScaling, false);
assert(!output.args.includes('-hwaccel'), 'sin tarjeta no se pide decodificación acelerada');

// --- Cadena completa en la tarjeta de video ---
// Es el objetivo de la aceleración: decodificar, escalar y codificar sin que
// los frames bajen a memoria del sistema. Antes el escalado iba por CPU con un
// solo hilo y la tarjeta quedaba esperando frames.
const nvenc = hardware.BACKENDS.find((backend) => backend.id === 'nvenc');
assert(nvenc && nvenc.pipeline, 'NVIDIA puede escalar dentro de la tarjeta');
const noCopy = { ...copyable, videoCodec: 'vp9' };
const gpuOutput = hls.buildHlsArgs({
  inputFile: '/tmp/source.mp4', outputDir: '/tmp/out', info: noCopy, ladder: landscape,
  backend: { ...nvenc, accelerated: true }
});
assert.strictEqual(gpuOutput.useCopy, false);
assert.strictEqual(gpuOutput.accelerated, true);
assert.strictEqual(gpuOutput.hardwareScaling, true);
assert.deepStrictEqual(
  gpuOutput.args.slice(0, gpuOutput.args.indexOf('-i')).slice(-4),
  ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda'],
  'la decodificación se pide antes de -i y deja los frames en la tarjeta');
const gpuFilter = gpuOutput.args[gpuOutput.args.indexOf('-filter_complex') + 1];
assert(gpuFilter.includes('scale_cuda=w=1280:h=720'), 'el escalado ocurre en la tarjeta');
assert(!gpuFilter.includes('scale=w='), 'ninguna rama vuelve al escalado por procesador');
assert(!gpuOutput.args.some((arg) => arg.startsWith('-pix_fmt')),
  'pedir yuv420p sobre frames de GPU los obliga a bajar a memoria del sistema');
assert(gpuOutput.backendLabel.includes('cadena completa'),
  'el registro distingue la cadena completa de la aceleración parcial');

// Un backend que codifica en hardware pero no sabe escalar ahí (AMD en
// Windows, o NVIDIA con un driver viejo) conserva el codificador y solo el
// escalado vuelve al procesador.
const partialOutput = hls.buildHlsArgs({
  inputFile: '/tmp/source.mp4', outputDir: '/tmp/out', info: noCopy, ladder: landscape,
  backend: { ...nvenc, accelerated: true, pipeline: null }
});
assert.strictEqual(partialOutput.accelerated, true);
assert.strictEqual(partialOutput.hardwareScaling, false, 'sin escalador de hardware se avisa');
assert(!partialOutput.args.includes('-hwaccel'), 'no se pide una decodificación que no se puede usar');
assert(partialOutput.args[partialOutput.args.indexOf('-filter_complex') + 1].includes('scale=w=1280'),
  'el escalado cae al procesador sin perder el codificador de la tarjeta');
assert(partialOutput.args.some((arg) => arg === 'h264_nvenc'), 'la tarjeta sigue codificando');

// Smart-copy y cadena de hardware no se combinan: copiar el escalón superior
// necesita el stream original, que la decodificación en GPU ya no entrega.
const copyOutput = hls.buildHlsArgs({
  inputFile: '/tmp/source.mp4', outputDir: '/tmp/out', info: copyable, ladder: landscape,
  backend: { ...nvenc, accelerated: true }
});
assert.strictEqual(copyOutput.useCopy, true, 'copiar ahorra más que escalar en hardware');
assert.strictEqual(copyOutput.hardwareScaling, false);
assert(!copyOutput.args.includes('-hwaccel'));

const balanced = resources.buildResourcePlan('balanced', 4, 12);
assert.strictEqual(balanced.cpuBudget, 4, '40% de 12 hilos se redondea hacia abajo a 4');
assert.deepStrictEqual(balanced.encoderThreads, [1, 1, 1, 1]);
assert.strictEqual(balanced.encoderThreads.reduce((sum, value) => sum + value, 0), 4,
  'el presupuesto se reparte globalmente y no por rendition');
// El equipo del usuario: 20 hilos logicos. Con 8 para FreeFrame quedan 12
// libres, que es lo que permite seguir trabajando mientras convierte.
const userMachine = resources.buildResourcePlan('balanced', 4, 20);
assert.strictEqual(userMachine.cpuBudget, 8, '40% de 20 hilos deja 8 para la conversión');
assert.deepStrictEqual(userMachine.encoderThreads, [2, 2, 2, 2]);
assert.strictEqual(userMachine.lowPriority, true, 'Equilibrado siempre cede paso al resto del sistema');
for (let encoders = 1; encoders <= 4; encoders += 1) {
  const plan = resources.buildResourcePlan('balanced', encoders, 12);
  assert(plan.encoderThreads.every((threads) => threads >= 1));
  assert.strictEqual(plan.encoderThreads.reduce((sum, value) => sum + value, 0), plan.cpuBudget);
}
const smallMachine = resources.buildResourcePlan('balanced', 4, 4);
assert.deepStrictEqual(smallMachine.encoderThreads, [1, 1, 1, 1],
  'en equipos pequeños cada salida conserva el mínimo técnico de un hilo');
assert.strictEqual(smallMachine.lowPriority, true, 'la prioridad baja protege al sistema cuando el mínimo supera el presupuesto');
const turbo = resources.buildResourcePlan('turbo', 4, 12);
assert.deepStrictEqual(turbo.encoderThreads, []);
assert.strictEqual(turbo.lowPriority, false);
assert.strictEqual(turbo.cpuBudget, 12, 'turbo sin tarjeta usa el procesador completo');
assert.strictEqual(turbo.filterThreads, null);

// Turbo (3 a la vez): cada conversión pide algo más que los hilos lógicos y
// el sistema los reparte entre las que corren; al terminar una, las demás
// aprovechan el lugar sin esperar a nadie.
const turbo3 = resources.buildResourcePlan('turbo3', 4, 12);
assert.strictEqual(resources.TURBO_PLUS_SHARE, 1.25);
assert.strictEqual(turbo3.cpuBudget, 15, 'Turbo+ usa un 25% más de hilos que núcleos lógicos');
assert.strictEqual(turbo3.encoderThreads.reduce((sum, value) => sum + value, 0), 15);
assert.strictEqual(turbo3.lowPriority, false);
assert.strictEqual(turbo3.profile, 'turbo3');
const turbo3Gpu = resources.buildResourcePlan('turbo3', 0, 20, true);
assert.strictEqual(turbo3Gpu.cpuBudget, 12, 'con tarjeta conserva el techo de Turbo');
assert.strictEqual(turbo3Gpu.profile, 'turbo3');
assert.strictEqual(resources.maxConcurrent('turbo3'), 3, 'Turbo (3 a la vez) admite tres conversiones');
assert.strictEqual(resources.maxConcurrent('turbo'), 1);
assert.strictEqual(resources.maxConcurrent('balanced'), 1, 'Equilibrado sigue de uno en uno');

// --- Las tres combinaciones de perfil que pidió el usuario ---
// "que se aproveche bien la gpu, con modo turbo y el cpu no es necesario que
// ocupe todo su capacidad": con tarjeta el techo baja al 60%, que alcanza de
// sobra para alimentarla.
const turboGpu = resources.buildResourcePlan('turbo', 0, 20, true);
assert.strictEqual(resources.TURBO_GPU_SHARE, 0.60);
assert.strictEqual(turboGpu.cpuBudget, 12, '60% de 20 hilos para alimentar la tarjeta');
assert.strictEqual(turboGpu.filterThreads, 12, 'el escalado usa el presupuesto completo');
assert.strictEqual(turboGpu.lowPriority, false, 'bajar la prioridad deja la tarjeta esperando frames');
assert.deepStrictEqual(turboGpu.encoderThreads, [], 'la tarjeta codifica: no hay hilos que repartir');

// Equilibrado con tarjeta conserva su techo del 40%, pero ya no desperdicia el
// escalado en un solo hilo: sin encoders de software no hay con quién competir.
const balancedGpu = resources.buildResourcePlan('balanced', 0, 20, true);
assert.strictEqual(balancedGpu.cpuBudget, 8, 'Equilibrado sigue limitado al 40%');
assert.strictEqual(balancedGpu.filterThreads, 8, 'el escalado aprovecha todo el presupuesto');
assert.strictEqual(balancedGpu.lowPriority, true, 'Equilibrado sigue cediendo paso al resto del sistema');
assert.strictEqual(resources.buildResourcePlan('balanced', 4, 20, false).filterThreads, 1,
  'sin tarjeta el único hilo de filtros sigue protegiendo el presupuesto de x264');

// Turbo (3 a la vez) es el valor por defecto, pero una preferencia guardada manda.
assert.strictEqual(resources.DEFAULT_PROFILE, 'turbo3');
assert.strictEqual(resources.normalizeProfile(undefined), 'turbo3', 'quien nunca eligió obtiene Turbo (3 a la vez)');
assert.strictEqual(resources.normalizeProfile('balanced'), 'balanced', 'la elección guardada se respeta');
assert.strictEqual(resources.normalizeProfile('turbo'), 'turbo', 'Turbo (1 a la vez) se respeta');
assert.strictEqual(resources.normalizeProfile('turbo3'), 'turbo3');
assert.strictEqual(resources.normalizeProfile('cualquier-cosa'), 'turbo3');

// --- El regreso a Turbo al estrenar la version ---
// Los equipos que ya tenian equilibrado guardado seguian al 40% aunque el
// default sea turbo. La marca hace que esto ocurra UNA vez por instalacion.
const resourceProfilePath = require.resolve('../dist/main/features/convert/encoding/resource-profile');
function loadResourceProfile(repo) {
  delete require.cache[resourceProfilePath];
  const previousLoad = Module._load;
  Module._load = function patchedRepo(request, parent, isMain) {
    if (parent?.filename === resourceProfilePath && request === '../../../core/db/preferences.repo') return repo;
    return previousLoad.call(this, request, parent, isMain);
  };
  try {
    return require(resourceProfilePath);
  } finally {
    Module._load = previousLoad;
    delete require.cache[resourceProfilePath];
  }
}
function fakePreferences(initial) {
  const values = new Map(Object.entries(initial || {}));
  return {
    values,
    writes: [],
    get(key, fallback) { return values.has(key) ? values.get(key) : fallback; },
    set(key, value) { values.set(key, value); this.writes.push(key); }
  };
}

const PROFILE_KEY = 'conversion.resourceProfile';
const RESET_KEY = 'conversion.resourceProfile.turbo3Reset';

const hadBalanced = fakePreferences({ [PROFILE_KEY]: 'balanced' });
const firstRun = loadResourceProfile(hadBalanced).applyTurboReset();
assert.deepStrictEqual(firstRun, { applied: true, previous: 'balanced' },
  'quien tenia equilibrado guardado pasa a Turbo (3 a la vez) y se le avisa');
assert.strictEqual(hadBalanced.values.get(PROFILE_KEY), 'turbo3');

// Quien tenía Turbo (1 a la vez) también pasa una vez al nuevo valor.
const hadTurbo = fakePreferences({ [PROFILE_KEY]: 'turbo' });
assert.deepStrictEqual(loadResourceProfile(hadTurbo).applyTurboReset(), { applied: true, previous: 'turbo' });
assert.strictEqual(hadTurbo.values.get(PROFILE_KEY), 'turbo3');
hadTurbo.values.set(PROFILE_KEY, 'turbo');
assert.deepStrictEqual(loadResourceProfile(hadTurbo).applyTurboReset(), { applied: false, previous: null },
  'si después vuelve a Turbo (1 a la vez), se respeta');
assert.strictEqual(hadTurbo.values.get(PROFILE_KEY), 'turbo');
assert.strictEqual(hadBalanced.values.get(RESET_KEY), true, 'la marca impide repetirlo');

// Vuelve a elegir equilibrado despues: su eleccion ya no se toca nunca mas.
hadBalanced.values.set(PROFILE_KEY, 'balanced');
const secondRun = loadResourceProfile(hadBalanced).applyTurboReset();
assert.deepStrictEqual(secondRun, { applied: false, previous: null });
assert.strictEqual(hadBalanced.values.get(PROFILE_KEY), 'balanced',
  'con la marca puesta, equilibrado se respeta');

// Instalacion nueva: ya estaba en turbo, asi que no hay nada que anunciar.
const fresh = fakePreferences({});
const freshRun = loadResourceProfile(fresh).applyTurboReset();
assert.strictEqual(freshRun.applied, false, 'sin preferencia previa no se avisa de ningun cambio');
assert.strictEqual(fresh.values.get(PROFILE_KEY), 'turbo3');
assert.strictEqual(fresh.values.get(RESET_KEY), true);

const alreadyTurbo = fakePreferences({ [PROFILE_KEY]: 'turbo3' });
const turboRun = loadResourceProfile(alreadyTurbo).applyTurboReset();
assert.deepStrictEqual(turboRun, { applied: false, previous: 'turbo3' });
assert.deepStrictEqual(alreadyTurbo.writes, [RESET_KEY], 'a quien ya estaba en Turbo (3 a la vez) solo se le marca');

// Un fallo del almacen de preferencias no puede impedir que la app abra.
const broken = {
  get() { throw new Error('base de datos bloqueada'); },
  set() { throw new Error('base de datos bloqueada'); }
};
assert.deepStrictEqual(loadResourceProfile(broken).applyTurboReset(), { applied: false, previous: null },
  'si el almacen falla, el arranque continua sin perfil nuevo');

if (process.platform !== 'win32') {
  const invocation = runner.spawnCommand(['-version'], true);
  assert.strictEqual(invocation.command, 'nice');
  assert.deepStrictEqual(invocation.args.slice(0, 2), ['-n', '10']);
}

const blocks = [];
const parse = progress.createProgressParser((value) => blocks.push(value));
parse('frame=10\nout_time_us=3000000\nspe');
parse('ed=2.0x\nprogress=continue\n');
assert.deepStrictEqual(blocks[0], { outTimeUs: 3000000, speed: 2, frame: 10, done: false });
assert.deepStrictEqual(progress.computeStats(blocks[0], 10), { percent: 30, elapsedSec: 3, etaSec: 4 });

// --- La velocidad queda registrada para poder leer un "se quedó parado" ---
const steady = progress.createSpeedTracker();
assert.strictEqual(steady.track(0), false, 'la velocidad desconocida (0) no cuenta como muestra');
for (const value of [4, 4, 4, 4, 4, 4]) assert.strictEqual(steady.track(value), false);
const steadySummary = steady.summary();
assert.strictEqual(steadySummary.samples, 6, 'solo cuenta las muestras con velocidad real');
assert.strictEqual(steadySummary.average, 4);
assert.deepStrictEqual([steadySummary.min, steadySummary.max, steadySummary.last], [4, 4, 4]);
assert.strictEqual(steadySummary.dropped, false, 'una conversión pareja nunca se reporta como caída');

// El arranque de FFmpeg siempre es lento: no debe contarse como caída.
const warmup = progress.createSpeedTracker();
for (const value of [0.5, 0.6, 0.7, 6, 6]) assert.strictEqual(warmup.track(value), false);
assert.strictEqual(warmup.summary().dropped, false);

const dropping = progress.createSpeedTracker();
for (const value of [8, 8, 8, 8, 8, 8]) dropping.track(value);
assert.strictEqual(dropping.track(1), false, 'una muestra suelta puede ser ruido, no se avisa');
assert.strictEqual(dropping.track(1), false);
assert.strictEqual(dropping.track(1), true, 'una caída sostenida a menos de la mitad sí se avisa');
assert.strictEqual(dropping.track(1), false, 'el aviso de caída no se repite en cada bloque');
const droppedSummary = dropping.summary();
assert.strictEqual(droppedSummary.dropped, true);
assert.deepStrictEqual([droppedSummary.min, droppedSummary.max], [1, 8]);

assert.strictEqual(jobs.reserve('/tmp/Clase.mp4'), true, 'reserva el trabajo antes de iniciar FFmpeg');
assert.strictEqual(jobs.isActive('/tmp/Clase.mp4'), true);
assert.strictEqual(jobs.cancel('/tmp/Clase.mp4'), true, 'se puede cancelar durante probe o preparación');
assert.strictEqual(jobs.wasCancelled('/tmp/Clase.mp4'), true);
jobs.unregister('/tmp/Clase.mp4');

// El portero deja entrar lo que diga el perfil, nunca más de tres.
assert.strictEqual(gate.MAX_PARALLEL, 3);
const realLimit = resources.concurrencyLimit;
let profileLimit = 1;
resources.concurrencyLimit = () => profileLimit;
assert.strictEqual(gate.maxActive(), 1, 'Turbo (1 a la vez) y Equilibrado: un video por vez');
profileLimit = 3;
assert.strictEqual(gate.maxActive(), 3, 'Turbo (3 a la vez): tres videos');
profileLimit = 9;
assert.strictEqual(gate.maxActive(), 3, 'nunca más de tres, aunque el perfil pida más');
resources.concurrencyLimit = () => { throw new Error('sin preferencias'); };
assert.strictEqual(gate.maxActive(), 1, 'si no se puede leer el perfil, se va a lo seguro');
profileLimit = 1;
resources.concurrencyLimit = () => profileLimit;
assert.strictEqual(gate.MEMORY_RESERVE_SHARE, 0.30);
const GIB = 1024 * 1024 * 1024;
// El equipo del usuario reporta 33257584 KiB (~31,7 GiB): el 30% deja cerca de
// los 10 GiB libres que pidio reservar.
const userMemory = 33257584 * 1024;
const userReserve = gate.requiredFreeBytes(userMemory);
assert.strictEqual(userReserve, Math.floor(userMemory * 0.30));
assert(userReserve > 9 * GIB && userReserve <= 10 * GIB,
  'en el equipo del usuario la reserva ronda los 10 GiB');
assert.strictEqual(gate.requiredFreeBytes(64 * GIB), 10 * GIB,
  'en equipos muy grandes la reserva se topa en 10 GiB y no crece sin límite');
assert.strictEqual(gate.requiredFreeBytes(16 * GIB), Math.floor(16 * GIB * 0.30),
  'con 16 GiB la reserva es el 30% y no el techo');
assert.strictEqual(gate.requiredFreeBytes(1 * GIB), 512 * 1024 * 1024,
  'nunca se exige menos del minimo tecnico');
assert.strictEqual(gate.requiredFreeBytes(0), 0, 'sin dato de memoria no se bloquea la conversión');

async function main() {
  // Dos conversiones pedidas a la vez deben ejecutarse una tras otra.
  assert.strictEqual(gate.activeCount(), 0);
  const releaseFirst = await gate.acquire({ label: 'primera.mp4' });
  assert.strictEqual(gate.activeCount(), 1);
  let secondStarted = false;
  const secondPending = gate.acquire({ label: 'segunda.mp4' }).then((release) => {
    secondStarted = true;
    return release;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(secondStarted, false, 'la segunda conversión espera su turno');
  assert.strictEqual(gate.waitingCount(), 1);
  releaseFirst();
  const releaseSecond = await secondPending;
  assert.strictEqual(secondStarted, true, 'al liberar el turno arranca la que esperaba');
  assert.strictEqual(gate.activeCount(), 1, 'nunca hay dos conversiones activas');
  releaseSecond();
  releaseSecond();
  assert.strictEqual(gate.activeCount(), 0, 'liberar dos veces no desbalancea el contador');

  // Cancelar mientras espera turno no deja el portero tomado.
  const releaseBusy = await gate.acquire({ label: 'ocupando.mp4' });
  let cancelled = false;
  const rejected = gate.acquire({ label: 'cancelada.mp4', isCancelled: () => cancelled });
  await new Promise((resolve) => setImmediate(resolve));
  cancelled = true;
  releaseBusy();
  await assert.rejects(rejected, /cancelada/i, 'una conversión cancelada no toma el turno');
  assert.strictEqual(gate.activeCount(), 0, 'el turno queda libre tras la cancelación');

  // Turbo (3 a la vez): tres entran al instante y la cuarta espera su lugar.
  profileLimit = 3;
  const three = [];
  for (let i = 0; i < 3; i += 1) three.push(await gate.acquire({ label: `v${i}.mp4` }));
  assert.strictEqual(gate.activeCount(), 3, 'las tres primeras empiezan sin esperar');
  let fourthStarted = false;
  const fourth = gate.acquire({ label: 'v3.mp4' }).then((release) => { fourthStarted = true; return release; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(fourthStarted, false, 'la cuarta espera su lugar');
  three[1]();
  const releaseFourth = await fourth;
  assert.strictEqual(gate.activeCount(), 3, 'al terminar una, entra la que esperaba');
  three[0](); three[2](); releaseFourth();
  assert.strictEqual(gate.activeCount(), 0);
  resources.concurrencyLimit = realLimit;

  const hashA = storage.getVideoOutputDir('/tmp/Clase.mp4', 'a'.repeat(64));
  const hashB = storage.getVideoOutputDir('/tmp/Clase.mp4', 'b'.repeat(64));
  assert(hashA.endsWith('clase--aaaaaaaaaaaa'), 'la ruta incluye la identidad del contenido');
  assert.notStrictEqual(hashA, hashB, 'el mismo nombre con bytes distintos no comparte salida');
  assert.strictEqual(storage.getVideoOutputDir('/tmp/Clase.mp4', 'a'.repeat(64)), hashA,
    'la misma huella conserva una ruta estable sin sufijos numéricos');

  const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freeframe-hash-'));
  try {
    const first = path.join(fixtureDir, 'clase.mp4');
    const renamed = path.join(fixtureDir, 'otra-clase.mov');
    const changed = path.join(fixtureDir, 'clase-cambiada.mp4');
    fs.writeFileSync(first, 'contenido-identico');
    fs.writeFileSync(renamed, 'contenido-identico');
    fs.writeFileSync(changed, 'contenido-diferente');
    const [firstHash, renamedHash, changedHash] = await Promise.all([
      fileHash.sha256File(first), fileHash.sha256File(renamed), fileHash.sha256File(changed)
    ]);
    assert.strictEqual(firstHash, renamedHash, 'un archivo renombrado conserva la misma huella');
    assert.notStrictEqual(firstHash, changedHash, 'bytes diferentes producen otra conversión');
  } finally {
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  }

  console.log('ffmpeg: PASS');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
