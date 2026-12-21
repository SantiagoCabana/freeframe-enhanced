'use strict';

const { ipcMain } = require('electron');

const service = require('./publication.service');
import type { PublicationJobInput } from '../../../shared/contracts/index.js';

function register(): void {
  service.start();
  ipcMain.handle('publication:enqueue', (_event: unknown, items: PublicationJobInput[]) => service.enqueue(items));
  ipcMain.handle('publication:jobs', () => service.snapshots());
  ipcMain.handle('publication:cancel', (_event: unknown, id: string) => ({ cancelled: service.cancel(id) }));
  ipcMain.handle('publication:cancelAll', () => ({ cancelled: service.cancelAll() }));
  ipcMain.handle('publication:resumeAll', () => ({ resumed: service.resumeAll() }));
  ipcMain.handle('publication:pause', (_event: unknown, id: string, paused: boolean) => {
    const state = service.pause(id, paused);
    return { paused: state === null ? !paused : state };
  });
  ipcMain.handle('publication:retry', (_event: unknown, id: string) => ({ retried: service.retry(id) }));
  ipcMain.handle('publication:clear', () => ({ cleared: service.clearTerminal() }));
  ipcMain.handle('publication:openReport', () => service.openReport());
}

module.exports = {
  register,
  recover: service.recover,
  sendSnapshot: service.sendSnapshot,
  shutdown: service.shutdown
};
