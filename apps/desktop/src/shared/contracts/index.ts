/**
 * Los contratos que comparten el proceso principal, el preload y la interfaz.
 *
 * Estan repartidos por dominio en esta carpeta. Este archivo los reexporta
 * todos, asi que cualquier modulo puede seguir importando desde
 * `shared/contracts/index.js` y recibir lo mismo que antes.
 */

export type { VideoId, ProjectId, FolderId, AssetId, VersionId, UnknownRecord, IpcResult } from './common.js';
export type { VideoStatus, RenditionDto, VideoDto, LibraryListOptions, LibraryStats, LibraryRefreshResult } from './video.js';
export type { ConversionRendition, ConvertSuccess, ConvertFailure, ConvertResult, ConversionProgress, ConversionJobPhase, ConversionWaiting, ConversionJobSnapshot, ConversionBatchFileStatus, ConversionBatchFile, ConversionBatchState, ConversionBatchEvent, MediaProbeInfo, ConversionResourceProfile, ConversionProbe } from './convert.js';
export type { ShareTargetType, ShareVisibility, SharePermission, ShareOptions, ShareSummary } from './shares.js';
export type { ProjectSummary, ProjectDetails, ProjectChanges, FolderSummary, MediaFileSummary, AssetVersionSummary, AssetSummary, RecentVideoSummary, StorageUsage, AssetSearchResult, FreeFrameServer, ServerConfigResult, FreeFrameSession, FreeFrameStatus, LoginCredentials, LoginResult, AssetStreamResult, GlobalTrashState, ThumbnailUploadTarget, ThumbnailUploadResult, ThumbnailHistoryItem } from './freeframe.js';
export type { AssetPurgeResult, ProjectPurgeResult, FolderPurgeResult } from './purge.js';
export type { UploadStatus, UploadPhase, UploadOptions, UploadResult, UploadProgress, UploadError, UploadReportRecord, UploadRow } from './uploads.js';
export type { PublicationPhase, PublicationJobOptions, PublicationJobInput, PublicationJobSnapshot } from './publication.js';
export type { ActivityEntry, ActivityEntryInput, AlertConfigStatus } from './activity.js';
export type { UpdateStatus } from './updates.js';
export type { FilesApi, PreferencesApi, DiagnosticsApi, LogsApi, ConvertApi, PublicationsApi, LibraryApi, FreeFrameApi, UpdatesApi, DesktopApi } from './desktop-api.js';
export type { InvokeChannelMap, EventChannelMap } from './channels.js';
