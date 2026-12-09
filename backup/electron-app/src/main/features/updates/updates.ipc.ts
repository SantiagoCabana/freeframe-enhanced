'use strict';

const { ipcMain } = require('electron');

const service = require('./update.service');

function register(): void {
  service.start();
  ipcMain.handle('updates:status', () => service.status());
  ipcMain.handle('updates:open', () => service.open());
}

module.exports = {
  register,
  sendSnapshot: service.sendSnapshot,
  stop: service.stop
};
