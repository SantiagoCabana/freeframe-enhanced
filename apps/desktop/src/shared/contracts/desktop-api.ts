/**
 * La API que el preload expone al renderer en window.api.
 */

import type { ActivityEntry, ActivityEntryInput } from './activity.js';
import type { IpcResult, VideoId } from './common.js';
import type { ConversionBatchEvent, ConversionBatchState, ConversionJobSnapshot, ConversionProbe, ConversionProgress, ConversionWaiting, ConvertResult } from './convert.js';
import type { AssetSearchResult, AssetStreamResult, AssetSummary, AssetVersionSummary, FolderSummary, FreeFrameServer, FreeFrameSession, FreeFrameStatus, GlobalTrashState, LoginCredentials, LoginResult, ProjectChanges, ProjectDetails, ProjectSummary, RecentVideoSummary, StorageUsage, ServerConfigResult, ThumbnailHistoryItem, ThumbnailUploadResult } from './freeframe.js';
import type { PublicationJobInput, PublicationJobSnapshot } from './publication.js';
import type { AssetPurgeResult, FolderPurgeResult, ProjectPurgeResult } from './purge.js';
import type { ShareOptions, ShareSummary, ShareTargetType } from './shares.js';
import type { UpdateStatus } from './updates.js';
import type { UploadError, UploadOptions, UploadProgress, UploadResult, UploadRow } from './uploads.js';
import type { LibraryListOptions, LibraryRefreshResult, LibraryStats, VideoDto } from './video.js';

export interface FilesApi {
  pick(): Promise<string[]>;
  pickVideo(): Promise<string | null>;
  pickImage(): Promise<string | null>;
  fingerprint(filePath: string): Promise<string>;
  revealInFolder(targetPath: string): Promise<unknown>;
  pathsFromDrop(files: FileList): string[];
}

export interface PreferencesApi {
  get<T>(key: string, fallback?: T): Promise<IpcResult<T>>;
  set<T>(key: string, value: T): Promise<IpcResult<T>>;
}

export interface DiagnosticsApi {
  /**
   * La memoria no viaja en el latido: el proceso principal la mide con
   * `getProcessMemoryInfo()`, que da el consumo real del renderer.
   */
  heartbeat(sample: { eventLoopLagMs: number }): void;
}

export interface LogsApi {
  list(limit?: number): Promise<ActivityEntry[]>;
  listErrors(limit?: number): Promise<ActivityEntry[]>;
  clear(): Promise<boolean>;
  openErrorFile(): Promise<string>;
  write(entry: ActivityEntryInput): Promise<ActivityEntry | null>;
  onEntry(callback: (entry: ActivityEntry) => void): () => void;
}

export interface ConvertApi {
  run(filePath: string): Promise<ConvertResult>;
  cancel(filePath: string): Promise<{ cancelled: boolean }>;
  cancelAll(): Promise<{ cancelled: number }>;
  jobs(): Promise<ConversionJobSnapshot[]>;
  /** Arranca el lote en el proceso principal y vuelve con el estado inicial. */
  runBatch(files: string[]): Promise<ConversionBatchState>;
  /** Estado del lote, para repintar tras recargar la ventana. */
  batchState(): Promise<ConversionBatchState>;
  onProgress(callback: (progress: ConversionProgress) => void): () => void;
  onProbe(callback: (probe: ConversionProbe) => void): () => void;
  onWaiting(callback: (waiting: ConversionWaiting) => void): () => void;
  onJobs(callback: (jobs: ConversionJobSnapshot[]) => void): () => void;
  onBatch(callback: (event: ConversionBatchEvent) => void): () => void;
}

export interface PublicationsApi {
  enqueue(items: PublicationJobInput[]): Promise<PublicationJobSnapshot[]>;
  jobs(): Promise<PublicationJobSnapshot[]>;
  cancel(jobId: string): Promise<{ cancelled: boolean }>;
  cancelAll(): Promise<{ cancelled: number }>;
  resumeAll(): Promise<{ resumed: number }>;
  pause(jobId: string, paused: boolean): Promise<{ paused: boolean }>;
  retry(jobId: string): Promise<{ retried: boolean }>;
  clear(): Promise<{ cleared: number }>;
  openReport(): Promise<string>;
  onJobs(callback: (jobs: PublicationJobSnapshot[]) => void): () => void;
}

export interface LibraryApi {
  list(options?: LibraryListOptions): Promise<IpcResult<VideoDto[]>>;
  get(videoId: VideoId): Promise<IpcResult<VideoDto | null>>;
  stats(): Promise<IpcResult<LibraryStats>>;
  remove(videoId: VideoId, deleteFiles?: boolean, cancelActive?: boolean): Promise<IpcResult<{ deleted: boolean; filesDeleted?: boolean; reason?: string }>>;
  clearCancelled(): Promise<IpcResult<{ deleted: number }>>;
  reveal(videoId: VideoId): Promise<IpcResult<{ revealed: boolean; reason?: string }>>;
  exists(videoId: VideoId): Promise<IpcResult<{ exists: boolean }>>;
  refresh(): Promise<IpcResult<LibraryRefreshResult>>;
  preflight(filePaths: string[]): Promise<IpcResult<{ accepted: string[]; rejected: Array<{ path: string; name: string; reason: string }> }>>;
}

export interface FreeFrameApi {
  status(): Promise<IpcResult<FreeFrameStatus>>;
  login(credentials: LoginCredentials): Promise<IpcResult<LoginResult>>;
  logout(): Promise<IpcResult<{ loggedIn: false }>>;
  server(): Promise<IpcResult<FreeFrameServer | null>>;
  configureServer(address: string): Promise<IpcResult<ServerConfigResult>>;
  projects(): Promise<IpcResult<ProjectSummary[]>>;
  storageUsage(): Promise<IpcResult<StorageUsage>>;
  createProject(name: string, projectType?: string): Promise<IpcResult<ProjectSummary>>;
  deleteProject(projectId: string): Promise<IpcResult<{ deleted: true }>>;
  project(projectId: string): Promise<IpcResult<ProjectDetails>>;
  updateProject(projectId: string, changes: ProjectChanges): Promise<IpcResult<ProjectDetails>>;
  uploadProjectPoster(projectId: string, filePath: string): Promise<IpcResult<ProjectDetails>>;
  removeProjectPoster(projectId: string): Promise<IpcResult<{ removed: true }>>;
  deletedProjects(): Promise<IpcResult<GlobalTrashState>>;
  restoreProject(projectId: string): Promise<IpcResult<ProjectSummary>>;
  purgeProject(projectId: string): Promise<IpcResult<ProjectPurgeResult>>;
  assets(projectId: string, folderId?: string | null): Promise<IpcResult<AssetSummary[]>>;
  search(query: string): Promise<IpcResult<AssetSearchResult[]>>;
  asset(assetId: string): Promise<IpcResult<AssetSummary>>;
  assetStream(assetId: string, versionId?: string | null): Promise<IpcResult<AssetStreamResult>>;
  downloadQualities(assetId: string): Promise<IpcResult<import('./downloads.js').DownloadQuality[]>>;
  downloadStart(assetId: string, qualityId: string, name: string): Promise<IpcResult<import('./downloads.js').DownloadSnapshot | null>>;
  downloadState(): Promise<IpcResult<import('./downloads.js').DownloadSnapshot[]>>;
  downloadCancel(downloadId: string): Promise<IpcResult<boolean>>;
  downloadCancelAll(): Promise<IpcResult<number>>;
  onDownloadChanged(callback: (jobs: import('./downloads.js').DownloadSnapshot[]) => void): () => void;
  uploadThumbnail(assetId: string, source: { filePath?: string; streamUrl?: string; timeSeconds?: number }): Promise<IpcResult<ThumbnailUploadResult>>;
  thumbnailHistory(assetId: string): Promise<IpcResult<ThumbnailHistoryItem[]>>;
  activateThumbnail(assetId: string, thumbnailId: string): Promise<IpcResult<ThumbnailUploadResult>>;
  versions(assetId: string): Promise<IpcResult<AssetVersionSummary[]>>;
  publishVersion(assetId: string, versionId: string): Promise<IpcResult<AssetVersionSummary>>;
  recentVideos(skip: number, limit: number): Promise<IpcResult<RecentVideoSummary[]>>;
  updateAsset(assetId: string, changes: Partial<Pick<AssetSummary, 'name' | 'description'>>): Promise<IpcResult<AssetSummary>>;
  deleteAsset(assetId: string): Promise<IpcResult<{ deleted: true }>>;
  moveAsset(assetId: string, folderId: string | null): Promise<IpcResult<AssetSummary>>;
  folders(projectId: string, parentId?: string | null): Promise<IpcResult<FolderSummary[]>>;
  folderTree(projectId: string): Promise<IpcResult<FolderSummary[]>>;
  createFolder(projectId: string, name: string, parentId?: string | null): Promise<IpcResult<FolderSummary>>;
  updateFolder(folderId: string, changes: Partial<Pick<FolderSummary, 'name' | 'parent_id'>>): Promise<IpcResult<FolderSummary>>;
  deleteFolder(folderId: string): Promise<IpcResult<{ deleted: true }>>;
  trash(projectId: string): Promise<IpcResult<{ folders: FolderSummary[]; assets: AssetSummary[] }>>;
  restoreAsset(assetId: string): Promise<IpcResult<AssetSummary>>;
  restoreFolder(folderId: string): Promise<IpcResult<FolderSummary>>;
  purgeAsset(assetId: string): Promise<IpcResult<AssetPurgeResult>>;
  purgeFolder(folderId: string): Promise<IpcResult<FolderPurgeResult>>;
  shareLinks(projectId: string, search?: string): Promise<IpcResult<ShareSummary[]>>;
  assetShares(assetId: string): Promise<IpcResult<ShareSummary[]>>;
  shareDetails(token: string): Promise<IpcResult<ShareSummary>>;
  createShare(targetType: ShareTargetType, targetId: string, options: ShareOptions): Promise<IpcResult<ShareSummary>>;
  updateShare(token: string, changes: ShareOptions): Promise<IpcResult<ShareSummary>>;
  deleteShare(token: string): Promise<IpcResult<{ deleted: true }>>;
  selectProject(project: { projectId: string; projectName?: string | null }): Promise<IpcResult<FreeFrameSession>>;
  upload(options: UploadOptions): Promise<IpcResult<UploadResult>>;
  cancelUpload(videoId: VideoId): Promise<IpcResult<{ cancelled: boolean }>>;
  pauseUpload(videoId: VideoId, paused: boolean): Promise<IpcResult<{ paused: boolean }>>;
  uploadState(videoId: VideoId): Promise<IpcResult<{ row: UploadRow | null; active: boolean }>>;
  openRemote(url: string): Promise<IpcResult<{ opened: true }>>;
  copyText(text: string): Promise<IpcResult<{ copied: true }>>;
  onUploadProgress(callback: (progress: UploadProgress) => void): () => void;
  onUploadDone(callback: (result: UploadResult) => void): () => void;
  onUploadError(callback: (error: UploadError) => void): () => void;
}

export interface UpdatesApi {
  status(): Promise<UpdateStatus>;
  /** Abre el enlace que guarda el servicio; la interfaz no elige la direccion. */
  open(): Promise<{ opened: boolean }>;
  onChanged(callback: (status: UpdateStatus) => void): () => void;
}

export interface DesktopApi {
  files: FilesApi;
  convert: ConvertApi;
  library: LibraryApi;
  preferences: PreferencesApi;
  diagnostics: DiagnosticsApi;
  logs: LogsApi;
  freeframe: FreeFrameApi;
  publications: PublicationsApi;
  updates: UpdatesApi;
}
