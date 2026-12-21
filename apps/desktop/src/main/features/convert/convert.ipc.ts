'use strict';

const { ipcMain } = require('electron');

const jobs = require('../../core/conversion-jobs');
const { convertFile, sendJobSnapshot } = require('./convert.service');
const batch = require('./convert-batch');
import type { IpcMainInvokeEvent } from 'electron';

function register(): void {
  jobs.setNotifier(sendJobSnapshot);

  ipcMain.handle('video:jobs', () => jobs.snapshot());

  ipcMain.handle('video:convert', (event: IpcMainInvokeEvent, inputFile: string) => convertFile(inputFile, event.sender));

  ipcMain.handle('video:convertBatch', (_event: IpcMainInvokeEvent, files: string[]) => batch.start(files));

  ipcMain.handle('video:batchState', () => batch.state());

  ipcMain.handle('video:cancel', (_event: IpcMainInvokeEvent, inputFile: string) => {
    // El lote marca los que aun no arrancaron; `jobs` corta el que ya corre.
    const skipped = batch.cancelFile(inputFile);
    const stopped = jobs.cancel(inputFile);
    return { cancelled: skipped || stopped };
  });

  ipcMain.handle('video:cancelAll', () => {
    const pending = batch.cancelAll();
    return { cancelled: jobs.cancelAll() + pending };
  });
}

module.exports = { register, sendJobSnapshot };
