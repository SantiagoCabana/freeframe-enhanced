'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');
import type { IpcRendererEvent } from 'electron';
import type {
  ActivityEntry,
  ConversionProbe,
  ConversionProgress,
  ConversionWaiting,
  DesktopApi,
  UploadError,
  UploadProgress,
  UploadResult
} from '../shared/contracts/index.js';

type FileLikeCollection = FileList | ArrayLike<File> | File;
type IndexedFileCollection = { length?: number; [index: number]: File | null | undefined };

/**
 * Resolucion de rutas para archivos soltados en la ventana.
 *
 * Va INLINE a proposito. Este preload corre con `sandbox` activo (el valor por
 * defecto en Electron 32, y main.js no lo desactiva), y ahi `require` solo
 * admite 'electron' y un puñado de modulos internos: pedir un archivo propio
 * como './file-drop' lanza "module not found" y tumba el preload ENTERO, con
 * lo que `window.api` nunca se define y la app queda inservible.
 *
 * Desde Electron 32 el `File` del renderer ya no expone `.path`; la unica via
 * soportada es `webUtils.getPathForFile`, que solo existe aca. Es sincrona, asi
 * que no hace falta IPC: el renderer obtiene las rutas en el mismo turno del
 * evento `drop`, antes de que el navegador libere el `dataTransfer`.
 */
const SUPPORTED = Boolean(webUtils && typeof webUtils.getPathForFile === 'function');

// Tope de seguridad: sin el, un proxy que devolviera algo en cada indice
// dejaria el bucle girando para siempre.
const MAX_INDEXED_SCAN = 100000;

/**
 * Normaliza a un array de `File`.
 *
 * OJO con el contextBridge: un `FileList` llega como proxy plano y pierde
 * `length`, `Symbol.iterator` y `item()`; lo unico que sobrevive es el acceso
 * por indice. Por eso no alcanza con mirar `length`: si se confia en el, un
 * `FileList` real se toma por objeto suelto y el drop resuelve cero archivos.
 */
function toFileArray(input: FileLikeCollection | null | undefined): File[] {
  if (!input) return [];

  const indexed = input as IndexedFileCollection;

  // Coleccion con `length` fiable: array, o FileList sin proxy de por medio.
  if (typeof indexed.length === 'number') {
    const files: File[] = [];
    for (let i = 0; i < indexed.length; i += 1) {
      const item = indexed[i];
      if (item) files.push(item);
    }
    return files;
  }

  // Sin `length` pero con algo indexado: FileList que cruzo el contextBridge.
  if (indexed[0] !== undefined && indexed[0] !== null) {
    const files: File[] = [];
    for (let i = 0; i < MAX_INDEXED_SCAN; i += 1) {
      const item = indexed[i];
      if (item === undefined || item === null) break;
      files.push(item);
    }
    return files;
  }

  // Nada indexado: un `File` suelto.
  return [input as File];
}

/**
 * Rutas absolutas de los archivos soltados, en orden.
 *
 * Se descarta en silencio lo que no sea un archivo en disco: `getPathForFile`
 * lanza si recibe algo que no es un `File` (texto, una imagen arrastrada del
 * navegador) y devuelve cadena vacia si el `File` se construyo en JS. Un drop
 * mixto no debe fallar entero, asi que se filtra en vez de propagar.
 */
function pathsFromDrop(filesLike: FileList): string[] {
  if (!SUPPORTED) return [];

  const paths: string[] = [];

  for (const file of toFileArray(filesLike)) {
    let resolved;
    try {
      resolved = webUtils.getPathForFile(file);
    } catch {
      continue;
    }

    if (typeof resolved !== 'string') continue;

    const trimmed = resolved.trim();
    if (trimmed) paths.push(trimmed);
  }

  return paths;
}

/**
 * API expuesta al renderer, agrupada por dominio.
 * Cada namespace corresponde a un modulo IPC del proceso principal.
 */
const desktopApi: DesktopApi = {
  files: {
    pick: () => ipcRenderer.invoke('dialog:openFile'),
    pickVideo: () => ipcRenderer.invoke('dialog:openSingleVideo'),
    pickImage: () => ipcRenderer.invoke('dialog:openImage'),
    fingerprint: (filePath) => ipcRenderer.invoke('files:fingerprint', filePath),
    revealInFolder: (targetPath) => ipcRenderer.invoke('shell:openFolder', targetPath),

    /**
     * Rutas absolutas de un drop (`event.dataTransfer.files`).
     * Sincrono: debe llamarse dentro del handler de `drop`.
     */
    pathsFromDrop
  },

  convert: {
    run: (filePath) => ipcRenderer.invoke('video:convert', filePath),

    /** Cancela la conversion de un archivo puntual. */
    cancel: (filePath) => ipcRenderer.invoke('video:cancel', filePath),

    /** Cancela todas las conversiones en curso. */
    cancelAll: () => ipcRenderer.invoke('video:cancelAll'),

    jobs: () => ipcRenderer.invoke('video:jobs'),

    /**
     * Arranca el lote entero en el proceso principal.
     *
     * Devuelve enseguida: el avance llega por `onBatch`. El bucle vivia aca
     * antes, y con la ventana minimizada el salto de un archivo al siguiente
     * quedaba estrangulado.
     */
    runBatch: (files) => ipcRenderer.invoke('video:convertBatch', files),

    /** Estado del lote, para repintar la lista tras recargar la ventana. */
    batchState: () => ipcRenderer.invoke('video:batchState'),

    /**
     * Suscribe al progreso de FFmpeg.
     * Devuelve una funcion para desuscribirse y evitar listeners duplicados.
     */
    onProgress: (callback) => {
      const listener = (_event: IpcRendererEvent, payload: ConversionProgress) => callback(payload);
      ipcRenderer.on('video:progress', listener);
      return () => ipcRenderer.removeListener('video:progress', listener);
    },

    /** Metadatos del video, emitidos al inicio de cada conversion. */
    onProbe: (callback) => {
      const listener = (_event: IpcRendererEvent, payload: ConversionProbe) => callback(payload);
      ipcRenderer.on('video:probe', listener);
      return () => ipcRenderer.removeListener('video:probe', listener);
    },

    /** Aviso de que la conversion espera turno o memoria libre. */
    onWaiting: (callback) => {
      const listener = (_event: IpcRendererEvent, payload: ConversionWaiting) => callback(payload);
      ipcRenderer.on('video:waiting', listener);
      return () => ipcRenderer.removeListener('video:waiting', listener);
    },

    onJobs: (callback) => {
      const listener = (_event: IpcRendererEvent, payload: import('../shared/contracts/index.js').ConversionJobSnapshot[]) => callback(payload);
      ipcRenderer.on('video:jobsChanged', listener);
      return () => ipcRenderer.removeListener('video:jobsChanged', listener);
    },

    /** Avance del lote: cada aviso trae el estado completo. */
    onBatch: (callback) => {
      const listener = (_event: IpcRendererEvent, payload: import('../shared/contracts/index.js').ConversionBatchEvent) => callback(payload);
      ipcRenderer.on('video:batch', listener);
      return () => ipcRenderer.removeListener('video:batch', listener);
    }
  },

  publications: {
    enqueue: (items) => ipcRenderer.invoke('publication:enqueue', items),
    jobs: () => ipcRenderer.invoke('publication:jobs'),
    cancel: (jobId) => ipcRenderer.invoke('publication:cancel', jobId),
    cancelAll: () => ipcRenderer.invoke('publication:cancelAll'),
    resumeAll: () => ipcRenderer.invoke('publication:resumeAll'),
    pause: (jobId, paused) => ipcRenderer.invoke('publication:pause', jobId, paused),
    retry: (jobId) => ipcRenderer.invoke('publication:retry', jobId),
    clear: () => ipcRenderer.invoke('publication:clear'),
    openReport: () => ipcRenderer.invoke('publication:openReport'),
    onJobs: (callback) => {
      const listener = (_event: IpcRendererEvent, payload: import('../shared/contracts/index.js').PublicationJobSnapshot[]) => callback(payload);
      ipcRenderer.on('publication:jobsChanged', listener);
      return () => ipcRenderer.removeListener('publication:jobsChanged', listener);
    }
  },

  /** Historial de conversiones. */
  library: {
    list: (options) => ipcRenderer.invoke('library:list', options),
    get: (videoId) => ipcRenderer.invoke('library:get', videoId),
    stats: () => ipcRenderer.invoke('library:stats'),
    remove: (videoId, deleteFiles = false, cancelActive = false) =>
      ipcRenderer.invoke('library:delete', { videoId, deleteFiles, cancelActive }),
    clearCancelled: () => ipcRenderer.invoke('library:clearCancelled'),
    reveal: (videoId) => ipcRenderer.invoke('library:reveal', videoId),
    exists: (videoId) => ipcRenderer.invoke('library:exists', videoId),
    refresh: () => ipcRenderer.invoke('library:refresh'),
    preflight: (filePaths) => ipcRenderer.invoke('library:preflight', filePaths)
  },

  /**
   * Preferencias locales de la interfaz, persistidas en SQLite.
   * `fallback` es opcional: sin el se usa el valor por defecto del backend.
   */
  preferences: {
    get: (key, fallback) => ipcRenderer.invoke('prefs:get', { key, fallback }),
    set: (key, value) => ipcRenderer.invoke('prefs:set', { key, value })
  },

  diagnostics: {
    heartbeat: (sample) => ipcRenderer.send('renderer:heartbeat', sample)
  },

  logs: {
    list: (limit) => ipcRenderer.invoke('logs:list', limit),
    listErrors: (limit) => ipcRenderer.invoke('logs:listErrors', limit),
    clear: () => ipcRenderer.invoke('logs:clear'),
    openErrorFile: () => ipcRenderer.invoke('logs:openErrorFile'),
    write: (entry) => ipcRenderer.invoke('logs:write', entry),

    onEntry: (callback) => {
      const listener = (_event: IpcRendererEvent, payload: ActivityEntry) => callback(payload);
      ipcRenderer.on('logs:entry', listener);
      return () => ipcRenderer.removeListener('logs:entry', listener);
    }
  },

  /** Subida a FreeFrame. Los tokens viven en el proceso principal. */
  freeframe: {
    status: () => ipcRenderer.invoke('ff:status'),
    login: (credentials) => ipcRenderer.invoke('ff:login', credentials),
    logout: () => ipcRenderer.invoke('ff:logout'),
    server: () => ipcRenderer.invoke('ff:server'),
    configureServer: (address) => ipcRenderer.invoke('ff:configureServer', address),
    projects: () => ipcRenderer.invoke('ff:projects'),
    storageUsage: () => ipcRenderer.invoke('ff:storageUsage'),
    createProject: (name, projectType) => ipcRenderer.invoke('ff:createProject', { name, projectType }),
    deleteProject: (projectId) => ipcRenderer.invoke('ff:deleteProject', projectId),
    project: (projectId) => ipcRenderer.invoke('ff:project', projectId),
    updateProject: (projectId, changes) => ipcRenderer.invoke('ff:updateProject', { projectId, changes }),
    uploadProjectPoster: (projectId, filePath) => ipcRenderer.invoke('ff:uploadProjectPoster', { projectId, filePath }),
    removeProjectPoster: (projectId) => ipcRenderer.invoke('ff:removeProjectPoster', projectId),
    deletedProjects: () => ipcRenderer.invoke('ff:deletedProjects'),
    restoreProject: (projectId) => ipcRenderer.invoke('ff:restoreProject', projectId),
    purgeProject: (projectId) => ipcRenderer.invoke('ff:purgeProject', projectId),
    assets: (projectId, folderId) => ipcRenderer.invoke('ff:assets', { projectId, folderId }),
    search: (query) => ipcRenderer.invoke('ff:searchAssets', query),
    asset: (assetId) => ipcRenderer.invoke('ff:asset', assetId),
    assetStream: (assetId, versionId) => ipcRenderer.invoke('ff:assetStream', assetId, versionId ?? null),
    downloadQualities: (assetId) => ipcRenderer.invoke('ff:downloadQualities', assetId),
    downloadStart: (assetId, qualityId, name) => ipcRenderer.invoke('ff:downloadStart', assetId, qualityId, name),
    downloadState: () => ipcRenderer.invoke('ff:downloadState'),
    downloadCancel: (downloadId) => ipcRenderer.invoke('ff:downloadCancel', downloadId),
    downloadCancelAll: () => ipcRenderer.invoke('ff:downloadCancelAll'),
    onDownloadChanged: (callback) => {
      const listener = (_event: IpcRendererEvent, payload: import('../shared/contracts/downloads.js').DownloadSnapshot[]) => callback(payload);
      ipcRenderer.on('ff:downloadChanged', listener);
      return () => ipcRenderer.removeListener('ff:downloadChanged', listener);
    },
    uploadThumbnail: (assetId, source) => ipcRenderer.invoke('ff:uploadThumbnail', { assetId, source }),
    thumbnailHistory: (assetId) => ipcRenderer.invoke('ff:thumbnailHistory', assetId),
    activateThumbnail: (assetId, thumbnailId) => ipcRenderer.invoke('ff:activateThumbnail', { assetId, thumbnailId }),
    versions: (assetId) => ipcRenderer.invoke('ff:versions', assetId),
    publishVersion: (assetId, versionId) => ipcRenderer.invoke('ff:publishVersion', assetId, versionId),
    recentVideos: (skip, limit) => ipcRenderer.invoke('ff:recentVideos', skip, limit),
    updateAsset: (assetId, changes) => ipcRenderer.invoke('ff:updateAsset', { assetId, changes }),
    deleteAsset: (assetId) => ipcRenderer.invoke('ff:deleteAsset', assetId),
    moveAsset: (assetId, folderId) => ipcRenderer.invoke('ff:moveAsset', { assetId, folderId }),
    folders: (projectId, parentId) => ipcRenderer.invoke('ff:folders', { projectId, parentId }),
    folderTree: (projectId) => ipcRenderer.invoke('ff:folderTree', projectId),
    createFolder: (projectId, name, parentId) => ipcRenderer.invoke('ff:createFolder', { projectId, name, parentId }),
    updateFolder: (folderId, changes) => ipcRenderer.invoke('ff:updateFolder', { folderId, changes }),
    deleteFolder: (folderId) => ipcRenderer.invoke('ff:deleteFolder', folderId),
    trash: (projectId) => ipcRenderer.invoke('ff:trash', projectId),
    restoreAsset: (assetId) => ipcRenderer.invoke('ff:restoreAsset', assetId),
    restoreFolder: (folderId) => ipcRenderer.invoke('ff:restoreFolder', folderId),
    purgeAsset: (assetId) => ipcRenderer.invoke('ff:purgeAsset', assetId),
    purgeFolder: (folderId) => ipcRenderer.invoke('ff:purgeFolder', folderId),
    shareLinks: (projectId, search) => ipcRenderer.invoke('ff:shareLinks', { projectId, search }),
    assetShares: (assetId) => ipcRenderer.invoke('ff:assetShares', assetId),
    shareDetails: (token) => ipcRenderer.invoke('ff:shareDetails', token),
    createShare: (targetType, targetId, options) => ipcRenderer.invoke('ff:createShare', { targetType, targetId, options }),
    updateShare: (token, changes) => ipcRenderer.invoke('ff:updateShare', { token, changes }),
    deleteShare: (token) => ipcRenderer.invoke('ff:deleteShare', token),
    selectProject: (project) => ipcRenderer.invoke('ff:selectProject', project),
    upload: (options) => ipcRenderer.invoke('ff:upload', options),
    cancelUpload: (videoId) => ipcRenderer.invoke('ff:cancelUpload', videoId),
    pauseUpload: (videoId, paused) => ipcRenderer.invoke('ff:pauseUpload', videoId, paused),
    uploadState: (videoId) => ipcRenderer.invoke('ff:uploadState', videoId),
    openRemote: (url) => ipcRenderer.invoke('ff:openRemote', url),
    copyText: (text) => ipcRenderer.invoke('ff:copyText', text),

    onUploadProgress: (callback) => {
      const listener = (_event: IpcRendererEvent, payload: UploadProgress) => callback(payload);
      ipcRenderer.on('ff:uploadProgress', listener);
      return () => ipcRenderer.removeListener('ff:uploadProgress', listener);
    },

    onUploadDone: (callback) => {
      const listener = (_event: IpcRendererEvent, payload: UploadResult & { videoId: number }) => callback(payload);
      ipcRenderer.on('ff:uploadDone', listener);
      return () => ipcRenderer.removeListener('ff:uploadDone', listener);
    },

    onUploadError: (callback) => {
      const listener = (_event: IpcRendererEvent, payload: UploadError) => callback(payload);
      ipcRenderer.on('ff:uploadError', listener);
      return () => ipcRenderer.removeListener('ff:uploadError', listener);
    }
  },

  updates: {
    status: () => ipcRenderer.invoke('updates:status'),
    open: () => ipcRenderer.invoke('updates:open'),

    onChanged: (callback) => {
      const listener = (_event: IpcRendererEvent, payload: import('../shared/contracts/updates.js').UpdateStatus) => callback(payload);
      ipcRenderer.on('updates:changed', listener);
      return () => ipcRenderer.removeListener('updates:changed', listener);
    }
  }
};

contextBridge.exposeInMainWorld('api', desktopApi);
