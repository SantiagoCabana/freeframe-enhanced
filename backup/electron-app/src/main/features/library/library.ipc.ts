'use strict';

const { ipcMain } = require('electron');

const service = require('./library.service');
import type { IpcMainInvokeEvent } from 'electron';
import type { LibraryListOptions, VideoId } from '../../../shared/contracts/index.js';

function register(): void {
  ipcMain.handle('library:list', (_event: IpcMainInvokeEvent, options?: LibraryListOptions) => service.list(options));

  ipcMain.handle('library:get', (_event: IpcMainInvokeEvent, videoId: VideoId) => service.get(videoId));

  ipcMain.handle('library:stats', () => service.stats());

  ipcMain.handle('library:preflight', (_event: IpcMainInvokeEvent, filePaths: string[] = []) => service.preflight(filePaths));

  ipcMain.handle('library:delete', (_event: IpcMainInvokeEvent,
    payload: { videoId?: VideoId; deleteFiles?: boolean; cancelActive?: boolean } = {}) => service.remove(payload));

  ipcMain.handle('library:clearCancelled', () => service.clearCancelled());

  ipcMain.handle('library:reveal', (_event: IpcMainInvokeEvent, videoId: VideoId) => service.reveal(videoId));

  ipcMain.handle('library:exists', (_event: IpcMainInvokeEvent, videoId: VideoId) => service.exists(videoId));

  ipcMain.handle('library:refresh', () => service.refresh());
}

module.exports = { register };
