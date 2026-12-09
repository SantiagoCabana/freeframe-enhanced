'use strict';

const { ipcMain, dialog } = require('electron');
const { revealPath } = require('../core/fs/reveal');
const { sha256File } = require('../core/fs/file-hash');
import type { BrowserWindow, IpcMainInvokeEvent, OpenDialogOptions } from 'electron';

const VIDEO_EXTENSIONS = ['mp4', 'mkv', 'avi', 'mov'];

/**
 * @param {() => import('electron').BrowserWindow|null} getWindow
 */
function register(getWindow: () => BrowserWindow | null): void {
  const selectVideos = async (multiple: boolean): Promise<string[]> => {
    const properties: OpenDialogOptions['properties'] = multiple
      ? ['openFile', 'multiSelections']
      : ['openFile'];
    const { canceled, filePaths } = await dialog.showOpenDialog(getWindow(), {
      title: multiple ? 'Selecciona tus videos' : 'Selecciona un video',
      properties,
      filters: [{ name: 'Archivos de video', extensions: VIDEO_EXTENSIONS }]
    });

    if (canceled || filePaths.length === 0) return [];
    return filePaths;
  };

  ipcMain.handle('dialog:openFile', () => selectVideos(true));
  ipcMain.handle('dialog:openSingleVideo', async () => {
    const paths = await selectVideos(false);
    return paths[0] || null;
  });
  ipcMain.handle('dialog:openImage', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(getWindow(), {
      title: 'Selecciona una miniatura',
      properties: ['openFile'],
      filters: [{ name: 'Imágenes', extensions: ['jpg', 'jpeg', 'png', 'webp'] }]
    });
    return canceled ? null : filePaths[0] || null;
  });

  ipcMain.handle('files:fingerprint', (_event: IpcMainInvokeEvent, filePath: string) => sha256File(filePath));

  ipcMain.handle('shell:openFolder', (_event: IpcMainInvokeEvent, itemPath: string) => {
    return revealPath(itemPath);
  });
}

module.exports = { register, VIDEO_EXTENSIONS };
