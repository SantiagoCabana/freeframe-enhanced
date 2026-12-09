import type {
  ActivityEntry,
  AlertConfigStatus,
  AssetSummary as AssetSummaryContract,
  ConvertApi,
  DesktopApi as DesktopApiContract,
  FolderSummary as FolderSummaryContract,
  FreeFrameApi,
  IpcResult as IpcResultContract,
  LibraryApi,
  ProjectSummary as ProjectSummaryContract
} from './contracts/index.js';

export {};

declare global {
  interface IpcResult<T = unknown> extends IpcResultContract<T> {}

  interface ProjectSummary extends ProjectSummaryContract {}

  interface FolderSummary extends FolderSummaryContract {}

  interface AssetSummary extends AssetSummaryContract {}

  interface DesktopApi extends DesktopApiContract {}

  interface Window {
    api: DesktopApi;
  }
}
