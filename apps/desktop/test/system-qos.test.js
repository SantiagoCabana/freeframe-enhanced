'use strict';

/**
 * Lo que la aplicacion le pide a Windows, y lo que anota cuando el sistema
 * decide por su cuenta.
 *
 * Varios usuarios reportaron lo mismo: al minimizar la ventana, convertir se
 * volvia lentisimo o parecia detenerse. La causa es del sistema operativo
 * (Windows reparte velocidad segun lo que el usuario ve, y los portatiles
 * modernos se duermen aunque la app diga "necesito ejecutarme"), asi que la
 * respuesta tiene dos partes: pedir explicitamente alta calidad de servicio y
 * dejar rastro en el historial de lo que paso.
 *
 * Aqui no se ejecuta PowerShell: se revisa el script que se enviaria, que es lo
 * unico comprobable desde Linux, y se verifica que fuera de Windows no se
 * intente nada.
 */

const assert = require('assert');
const Module = require('module');

let checks = 0;
function check(label, condition) {
  assert.ok(condition, label);
  checks += 1;
}

// --- Dobles del entorno ---------------------------------------------------

const entries = [];
const activityLogDouble = {
  write: (level, source, message, detail = null, context = null) => {
    entries.push({ level, source, message, detail, context });
  },
  info: (source, message, detail = null, context = null) => {
    entries.push({ level: 'info', source, message, detail, context });
  },
  warning: (source, message, detail = null, context = null) => {
    entries.push({ level: 'warning', source, message, detail, context });
  }
};

// powerMonitor y la ventana solo emiten eventos: basta con poder dispararlos.
function createEmitter() {
  const handlers = new Map();
  return {
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(handler);
    },
    emit(event) {
      for (const handler of handlers.get(event) || []) handler();
    },
    has: (event) => handlers.has(event)
  };
}

const powerMonitor = createEmitter();
const mainWindow = createEmitter();

// El guardian de energia real necesitaria Electron: solo interesa su respuesta
// a "¿hay trabajo?", que es la condicion que filtra todo lo que se anota.
const powerGuardDouble = {
  working: false,
  keys: [],
  isBlocking() { return this.working; },
  heldKeys() { return this.keys; }
};

const activityLogPath = require.resolve('../dist/main/core/activity-log');
const powerGuardPath = require.resolve('../dist/main/core/power-guard');
const originalLoad = Module._load;
Module._load = function patched(request, parent, isMain) {
  if (request === 'electron') return { powerMonitor, app: { getPath: () => '/tmp' } };
  if (request === '../core/activity-log') return activityLogDouble;
  if (request === '../core/power-guard') return powerGuardDouble;
  return originalLoad.call(this, request, parent, isMain);
};
require.cache[activityLogPath] = {
  id: activityLogPath, filename: activityLogPath, loaded: true, exports: activityLogDouble
};
require.cache[powerGuardPath] = {
  id: powerGuardPath, filename: powerGuardPath, loaded: true, exports: powerGuardDouble
};

const qos = require('../dist/main/core/windows-qos');
const activityWatch = require('../dist/main/app/activity-watch');
Module._load = originalLoad;

// --- El script que saca el proceso del modo de eficiencia ----------------

const script = qos.buildScript(4321);
check('declara el proceso como alta calidad de servicio',
  script.includes('SetProcessInformation') && script.includes('state.StateMask = 0'));
check('usa la clase ProcessPowerThrottling (4)',
  script.includes('SetProcessInformation(process, 4, ref state'));
// 0x1 (velocidad de ejecucion) | 0x4 (resolucion del temporizador) = 5.
check('controla la velocidad y la resolucion del temporizador',
  script.includes('::Boost(4321, 5)'));
check('abre el proceso con permiso de consulta y de ajuste',
  script.includes('OpenProcess(0x0200 | 0x1000'));
check('cierra el manejador para no filtrarlo', script.includes('CloseHandle(process)'));
check('aborta al primer fallo en vez de seguir a ciegas',
  script.includes('$ErrorActionPreference = "Stop"'));

// --- El script que impide que el equipo se duerma ------------------------

const awakeScript = qos.buildAwakeScript();
check('pide que el sistema siga activo de forma continua',
  awakeScript.includes('SetThreadExecutionState') && awakeScript.includes('2147483648 -bor 1'));
// La peticion pertenece al hilo que la hace: si el proceso termina, se pierde.
check('el proceso auxiliar se queda vivo sosteniendo la peticion',
  awakeScript.includes('[System.Console]::In.ReadToEnd()'));
check('no pide mantener la pantalla encendida',
  !awakeScript.includes('ES_DISPLAY_REQUIRED') && !awakeScript.includes('-bor 2'));

// --- Fuera de Windows no hay nada que corregir ---------------------------

if (process.platform !== 'win32') {
  check('no se lanza PowerShell en Linux ni macOS', qos.requestHighQos(4321) === false);
  check('tampoco para el propio proceso', qos.requestHighQosForSelf() === false);
  check('ni se sostiene nada despierto', qos.holdSystemAwake() === null);
}
check('un pid invalido nunca intenta el ajuste',
  qos.requestHighQos(0) === false && qos.requestHighQos(null) === false
  && qos.requestHighQos(1.5) === false);
qos.releaseSystemAwake(null);
check('retirar una peticion inexistente no falla', true);

let killed = 0;
qos.releaseSystemAwake({ kill() { killed += 1; } });
check('retirar la peticion cierra el proceso que la sostenia', killed === 1);
qos.releaseSystemAwake({ kill() { throw new Error('ya terminó'); } });
check('si el auxiliar ya murio, retirarlo no rompe la aplicacion', true);

// --- El historial solo se ensucia cuando hay trabajo ---------------------

activityWatch.register(() => mainWindow);
check('observa la ventana y la energia del equipo',
  mainWindow.has('minimize') && mainWindow.has('restore') && powerMonitor.has('suspend')
  && powerMonitor.has('on-battery'));

powerGuardDouble.working = false;
mainWindow.emit('minimize');
powerMonitor.emit('on-battery');
powerMonitor.emit('suspend');
check('sin trabajo en curso no se anota nada', entries.length === 0);

powerGuardDouble.working = true;
powerGuardDouble.keys = ['convert:/Clase.mp4'];
mainWindow.emit('minimize');
check('minimizar durante una conversion queda registrado',
  entries.length === 1 && entries[0].source === 'Sistema'
  && entries[0].message.includes('minimizó')
  && entries[0].context.trabajos[0] === 'convert:/Clase.mp4');

entries.length = 0;
powerMonitor.emit('suspend');
check('suspender con trabajo pendiente se marca como aviso, no como dato suelto',
  entries.length === 1 && entries[0].level === 'warning');

entries.length = 0;
powerMonitor.emit('on-battery');
mainWindow.emit('restore');
powerMonitor.emit('on-ac');
check('bateria, corriente y restaurar completan la secuencia', entries.length === 3);

entries.length = 0;
activityWatch.register(() => mainWindow);
mainWindow.emit('minimize');
check('registrar dos veces no duplica los avisos', entries.length === 1);

console.log(`system-qos: PASS (${checks} comprobaciones)`);
