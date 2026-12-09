'use strict';

const dialogIpc = require('./dialog.ipc');
const convertIpc = require('../features/convert/convert.ipc');
const libraryIpc = require('../features/library/library.ipc');
const freeframeIpc = require('../features/freeframe/freeframe.ipc');
const logsIpc = require('../features/activity/logs.ipc');
const preferencesIpc = require('../features/preferences/preferences.ipc');
const publicationIpc = require('../features/publication/publication.ipc');
const updatesIpc = require('../features/updates/updates.ipc');
import type { BrowserWindow } from 'electron';

/**
 * Registro central de handlers IPC.
 * Se llama una sola vez, despues de que la app esta lista.
 *
 * @param {() => import('electron').BrowserWindow|null} getWindow
 */
function registerAll(getWindow: () => BrowserWindow | null): void {
  dialogIpc.register(getWindow);
  convertIpc.register();
  libraryIpc.register();
  freeframeIpc.register();
  publicationIpc.register();
  logsIpc.register(getWindow);
  preferencesIpc.register();
  updatesIpc.register();
}

module.exports = { registerAll };
