'use strict';

const { app, BrowserWindow, screen } = require('electron');
const path = require('path');

require('./core/stdio-guard').install();

// Test2 no debe reutilizar sesiones ni colas de la aplicación existente.
const testUserData = path.join(app.getPath('appData'), 'FreeFrame-desktop-test2');
app.setName('FreeFrame-desktop-test2');
app.setPath('userData', testUserData);

const rendererHealth = require('./app/renderer-health');
rendererHealth.startCrashReporter();

// Solo surte efecto antes de `app.whenReady()`. Los fallos de pantalla en
// blanco venian de un access violation del renderer, el sintoma clasico de un
// driver de video incompatible; si ya se repitio, este arranque va sin GPU.
if (rendererHealth.hardwareAccelerationDisabled()) {
  app.disableHardwareAcceleration();
}

const { registerAll } = require('./app/ipc-registry');
const jobs = require('./core/conversion-jobs');
const { getDb, closeDb } = require('./core/db/index');
const uploadsRepo = require('./core/db/uploads.repo');
const freeframeService = require('./features/freeframe/freeframe.service');
const { computeWindowSize } = require('./app/window');
const activityLog = require('./core/activity-log');
const powerGuard = require('./core/power-guard');
import type { BrowserWindow as BrowserWindowType, Event as ElectronEvent } from 'electron';

let mainWindow: BrowserWindowType | null = null;
let isQuitting = false;
let quitReady = false;

const getWindow = (): BrowserWindowType | null => mainWindow;

function createWindow(): void {
  // `screen` solo esta disponible despues de `app.whenReady()`.
  const { workAreaSize } = screen.getPrimaryDisplay();
  const size = computeWindowSize(workAreaSize);

  const window = new BrowserWindow({
    width: size.width,
    height: size.height,
    minWidth: size.minWidth,
    minHeight: size.minHeight,
    title: 'FreeFrame-desktop',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    backgroundColor: '#f4f6f8',
    // Coincide con el fondo real. Si Chromium reinicia el renderer, la ventana
    // nunca queda como una superficie azul que parezca una interfaz bloqueada.
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      // Al minimizar, Chromium estrangula los temporizadores de la ventana a
      // ~1 Hz y baja su prioridad. La conversion y la subida corren en el
      // proceso principal y no se detienen, pero la barra de progreso se
      // congelaba y al restaurar saltaba de golpe, dando la impresion de que
      // el trabajo habia estado detenido.
      backgroundThrottling: false
    },
    autoHideMenuBar: true
  });
  mainWindow = window;

  window.once('ready-to-show', () => {
    window.show();
  });

  window.webContents.on('did-finish-load', () => {
    require('./features/convert/convert.ipc').sendJobSnapshot();
    require('./features/publication/publication.ipc').sendSnapshot();
    require('./features/updates/updates.ipc').sendSnapshot();
  });

  rendererHealth.attach(
    window,
    path.join(__dirname, '..', 'renderer', 'index.html'),
    () => isQuitting,
    path.join(__dirname, '..', 'renderer', 'recovery.html')
  );

  window.on('closed', () => {
    mainWindow = null;
  });

  void window.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  // Se abre al arranque para que la primera conversion no pague el costo
  // de crear el archivo y correr las migraciones. Si falla, la app sigue
  // funcionando sin historial.
  try {
    getDb();
    // Una subida interrumpida por un cierre brusco quedo marcada como en
    // curso. Sin este barrido mostraria un progreso que nunca avanza.
    const stale = uploadsRepo.recoverStale();
    if (stale > 0) console.log(`[db] ${stale} subida(s) interrumpida(s) marcadas como fallidas`);
    const interrupted = require('./core/db/videos.repo').recoverInterruptedConversions();
    if (interrupted > 0) console.log(`[db] ${interrupted} conversión(es) interrumpida(s) marcadas como fallidas`);
    const recoveredJobs = require('./features/publication/publication.ipc').recover();
    if (recoveredJobs > 0) console.log(`[db] ${recoveredJobs} publicación(es) detenidas al recuperar la cola durable`);
    // Una sola vez por instalación: todos pasan a "Turbo (3 a la vez)", que
    // es el nuevo valor por defecto. Después de esto, elegir otro perfil
    // vuelve a respetarse.
    const turboReset = require('./features/convert/encoding/resource-profile').applyTurboReset();
    if (turboReset.applied) {
      activityLog.info('Conversión', 'Se activó Turbo (3 a la vez): ahora se convierten hasta tres videos al mismo tiempo. Puedes cambiarlo en Convertir → Uso del equipo.');
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[db] no se pudo inicializar la biblioteca:', message);
    activityLog.error('SQLite', 'No se pudo iniciar la biblioteca.', message);
  }

  // Windows baja la calidad de servicio de la aplicación en cuanto deja de
  // verla, y los procesos hijos la heredan: con la ventana minimizada, FFmpeg
  // arrancaba ya relegado a los núcleos de eficiencia. Esto la exime.
  require('./core/windows-qos').requestHighQosForSelf();

  registerAll(getWindow);
  rendererHealth.registerHeartbeat();
  createWindow();
  require('./app/activity-watch').register(getWindow);
  app.on('child-process-gone', (_event: unknown, details: import('electron').Details) => {
    if (!isQuitting) rendererHealth.logChildGone(details);
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Sin esto, cerrar la ventana durante una conversion deja procesos
// de FFmpeg huerfanos consumiendo CPU (en Windows quedan invisibles
// para el usuario, solo se ven en el Administrador de tareas).
app.on('before-quit', (event: ElectronEvent) => {
  if (quitReady) return;
  event.preventDefault();
  if (isQuitting) return;
  isQuitting = true;
  void Promise.all([
    require('./features/publication/publication.ipc').shutdown(),
    require('./features/freeframe/download.service').shutdown()
  ]).finally(() => {
    jobs.cancelAll();
    freeframeService.cancelAll();
    // Sin esto el temporizador de 6 horas mantendria vivo el proceso.
    require('./features/updates/updates.ipc').stop();
    // Ya no queda trabajo que proteger: el sistema puede volver a suspenderse.
    powerGuard.releaseAll();
    // Cierra el WAL solo cuando los callbacks del coordinador terminaron.
    closeDb();
    quitReady = true;
    app.quit();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
