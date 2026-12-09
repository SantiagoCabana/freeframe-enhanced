'use strict';

const { ipcMain } = require('electron');
const activityLog = require('../../core/activity-log');
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import type { ActivityEntry } from '../../../shared/contracts/index.js';

function register(getWindow: () => BrowserWindow | null): void {
  activityLog.setNotifier((entry: ActivityEntry) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send('logs:entry', entry);
  });

  ipcMain.handle('logs:list', (_event: IpcMainInvokeEvent, limit?: number) => activityLog.list(limit));
  ipcMain.handle('logs:listErrors', (_event: IpcMainInvokeEvent, limit?: number) => activityLog.listErrors(limit));
  ipcMain.handle('logs:clear', () => activityLog.clear());
  ipcMain.handle('logs:openErrorFile', () => activityLog.openErrorFile());
  ipcMain.handle('logs:write', (_event: IpcMainInvokeEvent, entry: Partial<ActivityEntry> = {}) => {
    return activityLog.write(entry.level, entry.source, entry.message, entry.detail);
  });

}

module.exports = { register };
