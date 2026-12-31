'use strict';

const { ipcMain, shell, clipboard } = require('electron');

const api = require('./api');
const thumbnail = require('./thumbnail');
const downloads = require('./download.service');
const service = require('./freeframe.service');
import type { IpcMainInvokeEvent } from 'electron';
import type { VideoId } from '../../../shared/contracts/index.js';
import type { UploadPayload } from './freeframe.service';

const { guard } = service;

function register(): void {
  // --- Sesion ---------------------------------------------------------------

  ipcMain.handle('ff:status', () => guard(async () => service.status(), null, null));

  ipcMain.handle('ff:login', (_event: IpcMainInvokeEvent, { email, password }: { email: string; password: string }) =>
    guard(async () => service.login(email, password), null, 'API de FreeFrame'));

  ipcMain.handle('ff:logout', () => guard(async () => { downloads.cancelAll(); return service.logout(); }, null, null));

  ipcMain.handle('ff:server', () => guard(async () => service.server(), null, null));
  ipcMain.handle('ff:configureServer', (_event: IpcMainInvokeEvent, address: string) => guard(async () => {
    if (typeof address !== 'string' || address.length > 2048) throw new Error('Introduce la dirección del servidor.');
    const result = await service.configureServer(address);
    // Las descargas en curso pertenecen a la sesión que se acaba de cerrar.
    if (result.signedOut) downloads.cancelAll();
    return result;
  }, null, null));
  ipcMain.handle('ff:downloadQualities', (_event: unknown, id: string) => guard(() => downloads.qualities(id)));
  ipcMain.handle('ff:downloadStart', (_event: unknown, id: string, quality: string, name: string) =>
    guard(() => downloads.start(id, quality, name)));
  ipcMain.handle('ff:downloadState', () => guard(async () => downloads.snapshot()));
  ipcMain.handle('ff:downloadCancel', (_event: unknown, downloadId: string) => guard(async () => downloads.cancel(downloadId)));
  ipcMain.handle('ff:downloadCancelAll', () => guard(async () => downloads.cancelAll()));

  ipcMain.handle('ff:projects', () => guard(async () => api.listProjects(), null, 'API de FreeFrame'));
  ipcMain.handle('ff:storageUsage', () => guard(async () => api.storageUsage()));
  ipcMain.handle('ff:createProject', (_event: IpcMainInvokeEvent, { name, projectType }: { name: string; projectType?: string }) =>
    guard(async () => api.createProject(name, projectType || 'team')));
  ipcMain.handle('ff:deleteProject', (_event: IpcMainInvokeEvent, projectId: string) => guard(async () => {
    await api.deleteProject(projectId);
    return { deleted: true };
  }));
  ipcMain.handle('ff:project', (_event: IpcMainInvokeEvent, projectId: string) =>
    guard(async () => api.getProject(projectId)));
  ipcMain.handle('ff:updateProject', (_event: IpcMainInvokeEvent, { projectId, changes }: { projectId: string; changes: { name?: unknown; description?: unknown; isPublic?: unknown } }) =>
    guard(async () => {
      const clean: { name?: string; description?: string | null; isPublic?: boolean } = {};
      if (changes?.name !== undefined) {
        const name = typeof changes.name === 'string' ? changes.name.trim() : '';
        if (!name || name.length > 255) throw new Error('El nombre del proyecto no puede quedar vacío.');
        clean.name = name;
      }
      if (changes?.description !== undefined) {
        const text = typeof changes.description === 'string' ? changes.description.trim() : '';
        if (text.length > 2000) throw new Error('La descripción es demasiado larga.');
        clean.description = text || null;
      }
      if (typeof changes?.isPublic === 'boolean') clean.isPublic = changes.isPublic;
      return api.updateProject(projectId, clean);
    }));
  ipcMain.handle('ff:uploadProjectPoster', (_event: IpcMainInvokeEvent, { projectId, filePath }: { projectId: string; filePath: string }) =>
    guard(async () => api.uploadProjectPoster(projectId, filePath)));
  ipcMain.handle('ff:removeProjectPoster', (_event: IpcMainInvokeEvent, projectId: string) =>
    guard(async () => api.removeProjectPoster(projectId)));
  ipcMain.handle('ff:deletedProjects', () => guard(async () => api.listDeletedProjects(), []));
  ipcMain.handle('ff:restoreProject', (_event: IpcMainInvokeEvent, projectId: string) =>
    guard(async () => api.restoreProject(projectId)));
  ipcMain.handle('ff:purgeProject', (_event: IpcMainInvokeEvent, projectId: string) =>
    guard(async () => api.purgeProject(projectId)));

  ipcMain.handle('ff:assets', (_event: IpcMainInvokeEvent, { projectId, folderId }: { projectId: string; folderId?: string | null }) =>
    guard(async () => api.listAssets(projectId, folderId || 'root'), []));
  ipcMain.handle('ff:searchAssets', (_event: IpcMainInvokeEvent, query: string) =>
    guard(async () => api.search(String(query || '').trim()), []));
  ipcMain.handle('ff:asset', (_event: IpcMainInvokeEvent, assetId: string) => guard(async () => api.getAsset(assetId)));
  ipcMain.handle('ff:assetStream', (_event: IpcMainInvokeEvent, assetId: string, versionId?: string | null) => guard(async () => api.getAssetStream(assetId, versionId)));
  ipcMain.handle('ff:uploadThumbnail', (_event: IpcMainInvokeEvent, payload: {
    assetId: string;
    source: { filePath?: string; streamUrl?: string; timeSeconds?: number };
  }) => guard(async () => thumbnail.uploadThumbnail(payload.assetId, payload.source)));
  ipcMain.handle('ff:thumbnailHistory', (_event: IpcMainInvokeEvent, assetId: string) =>
    guard(async () => api.thumbnailHistory(assetId), []));
  ipcMain.handle('ff:activateThumbnail', (_event: IpcMainInvokeEvent,
    { assetId, thumbnailId }: { assetId: string; thumbnailId: string }) =>
    guard(async () => api.activateThumbnail(assetId, thumbnailId)));
  ipcMain.handle('ff:versions', (_event: IpcMainInvokeEvent, assetId: string) => guard(async () => api.listVersions(assetId), []));
  ipcMain.handle('ff:publishVersion', (_event: IpcMainInvokeEvent, assetId: string, versionId: string) => guard(async () => api.publishVersion(assetId, versionId)));
  ipcMain.handle('ff:recentVideos', (_event: IpcMainInvokeEvent, skip: number, limit: number) => guard(async () => api.listRecentVideos(skip, limit), []));
  ipcMain.handle('ff:updateAsset', (_event: IpcMainInvokeEvent, { assetId, changes }: { assetId: string; changes: unknown }) =>
    guard(async () => api.updateAsset(assetId, changes)));
  ipcMain.handle('ff:deleteAsset', (_event: IpcMainInvokeEvent, assetId: string) => guard(async () => {
    await api.deleteAsset(assetId);
    return { deleted: true };
  }));
  ipcMain.handle('ff:moveAsset', (_event: IpcMainInvokeEvent, { assetId, folderId }: { assetId: string; folderId: string | null }) =>
    guard(async () => api.moveAsset(assetId, folderId)));

  ipcMain.handle('ff:folders', (_event: IpcMainInvokeEvent, { projectId, parentId }: { projectId: string; parentId?: string | null }) =>
    guard(async () => api.listFolders(projectId, parentId || 'root'), []));
  ipcMain.handle('ff:folderTree', (_event: IpcMainInvokeEvent, projectId: string) => guard(async () => api.folderTree(projectId), []));
  ipcMain.handle('ff:createFolder', (_event: IpcMainInvokeEvent, { projectId, name, parentId }: { projectId: string; name: string; parentId: string | null }) =>
    guard(async () => api.createFolder(projectId, name, parentId)));
  ipcMain.handle('ff:updateFolder', (_event: IpcMainInvokeEvent, { folderId, changes }: { folderId: string; changes: unknown }) =>
    guard(async () => api.updateFolder(folderId, changes)));
  ipcMain.handle('ff:deleteFolder', (_event: IpcMainInvokeEvent, folderId: string) => guard(async () => {
    await api.deleteFolder(folderId);
    return { deleted: true };
  }));
  ipcMain.handle('ff:trash', (_event: IpcMainInvokeEvent, projectId: string) => guard(async () => api.listTrash(projectId)));
  ipcMain.handle('ff:restoreAsset', (_event: IpcMainInvokeEvent, assetId: string) => guard(async () => api.restoreAsset(assetId)));
  ipcMain.handle('ff:restoreFolder', (_event: IpcMainInvokeEvent, folderId: string) => guard(async () => api.restoreFolder(folderId)));
  ipcMain.handle('ff:purgeAsset', (_event: IpcMainInvokeEvent, assetId: string) => guard(async () => api.purgeAsset(assetId)));
  ipcMain.handle('ff:purgeFolder', (_event: IpcMainInvokeEvent, folderId: string) => guard(async () => api.purgeFolder(folderId)));

  ipcMain.handle('ff:shareLinks', (_event: IpcMainInvokeEvent, { projectId, search }: { projectId: string; search?: string }) =>
    guard(async () => api.listShareLinks(projectId, search || ''), []));
  ipcMain.handle('ff:assetShares', (_event: IpcMainInvokeEvent, assetId: string) =>
    guard(async () => api.listAssetShares(assetId), []));
  ipcMain.handle('ff:shareDetails', (_event: IpcMainInvokeEvent, token: string) => guard(async () => api.shareDetails(token)));
  ipcMain.handle('ff:createShare', (_event: IpcMainInvokeEvent, { targetType, targetId, options }: { targetType: 'asset' | 'folder' | 'project'; targetId: string; options: unknown }) =>
    guard(async () => api.createShare(targetType, targetId, options)));
  ipcMain.handle('ff:updateShare', (_event: IpcMainInvokeEvent, { token, changes }: { token: string; changes: unknown }) =>
    guard(async () => api.updateShare(token, changes)));
  ipcMain.handle('ff:deleteShare', (_event: IpcMainInvokeEvent, token: string) => guard(async () => {
    await api.deleteShare(token);
    return { deleted: true };
  }));

  ipcMain.handle('ff:selectProject', (_event: IpcMainInvokeEvent, { projectId, projectName }: { projectId: string; projectName?: string | null }) =>
    guard(async () => service.selectProject(projectId, projectName), null, null));

  // --- Subida ---------------------------------------------------------------

  ipcMain.handle('ff:upload', (event: IpcMainInvokeEvent, payload: UploadPayload) =>
    guard(async () => service.uploadVideo(payload, event.sender), null, null));

  ipcMain.handle('ff:cancelUpload', (_event: IpcMainInvokeEvent, videoId: VideoId) =>
    guard(async () => service.cancelUpload(videoId), null, null));

  ipcMain.handle('ff:pauseUpload', (_event: IpcMainInvokeEvent, videoId: VideoId, paused: boolean) =>
    guard(async () => service.pauseUpload(videoId, paused), null, null));

  ipcMain.handle('ff:uploadState', (_event: IpcMainInvokeEvent, videoId: VideoId) =>
    guard(async () => service.uploadState(videoId), null, null));

  ipcMain.handle('ff:openRemote', (_event: IpcMainInvokeEvent, url: string) => guard(async () => {
    if (!/^https?:\/\//i.test(String(url || ''))) {
      throw new Error('Direccion invalida.');
    }
    await shell.openExternal(url);
    return { opened: true };
  }, null, null));

  ipcMain.handle('ff:copyText', (_event: IpcMainInvokeEvent, text: string) => guard(async () => {
    clipboard.writeText(String(text || ''));
    return { copied: true };
  }, null, null));
}

module.exports = { register };
